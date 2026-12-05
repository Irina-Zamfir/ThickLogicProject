// Network defense (Alin): flag -> re-verify -> resolve -> remove -> penalties (alin.md, steps 4-6).
// Rows are never deleted: removed users keep status `removed`, so history, penalties and the
// audit log survive and a mistaken removal can be undone.
import "server-only";
import { supabaseAdmin } from "./supabase";
import { REVERIFY_DEADLINE_HOURS, VOUCHES_REQUIRED } from "./constants";
import { getUser, getVouchees, getVouchers, revokeVouches, updateUser } from "./db";
import { HttpError } from "./http";
import { displayName, notify, notifyMany } from "./notifications";
import { runGraphScript } from "./graph-runner";
import { GATEWAY_APP_ID, reportActivity } from "./activity";
import type { Challenge, Flag, User, Vouch } from "./types";

// --- penalty tuning (alin.md step 6) -----------------------------------------------------------
export const TRUST_PENALTY_PER_STRIKE = 0.2;  // trust is scaled so a median member scores 1.0
export const STRIKES_TO_RESTRICT = 2;
export const ROOT_REMOVED_ADDS_TO_REVOKE = 2;
// Bridge rule only for flags that turned out mostly fake. Without this, the honest people who
// link a real village would lose vouching rights because 2 of its 8 members failed re-verification.
export const BRIDGE_MIN_FAKE_RATIO = 0.5;

const ACTIVE: Flag["status"][] = ["open", "reverifying"];
const RESTRICTED_PREFIX = "restricted: ";

function sb() {
  return supabaseAdmin();
}

/** Bulk read of users by id. Not in db.ts (Irina's list, #14); move it there if she adds it. */
export async function getUsers(ids: string[]): Promise<User[]> {
  if (ids.length === 0) return [];
  const out: User[] = [];
  for (let i = 0; i < ids.length; i += 200) { // keep the request URL short
    const { data, error } = await sb().from("users").select("*").in("id", ids.slice(i, i + 200));
    if (error) throw error;
    out.push(...(data as User[]));
  }
  return out;
}

async function getFlag(flagId: string): Promise<Flag> {
  const { data, error } = await sb().from("flags").select("*").eq("id", flagId).single();
  if (error) throw error;
  return data as Flag;
}

async function updateFlag(flagId: string, patch: Partial<Flag>): Promise<void> {
  const { error } = await sb().from("flags").update(patch).eq("id", flagId);
  if (error) throw error;
}

async function trustEvent(userId: string, delta: number, reason: string): Promise<void> {
  const { error } = await sb().from("trust_events").insert({ user_id: userId, delta, reason });
  if (error) throw error;
}

/** Restrictions are recorded in trust_events, so we never notify twice and never undo one by accident. */
async function isRestricted(userId: string): Promise<boolean> {
  const { count, error } = await sb().from("trust_events").select("id", { count: "exact", head: true })
    .eq("user_id", userId).like("reason", `${RESTRICTED_PREFIX}%`);
  if (error) throw error;
  return (count ?? 0) > 0;
}

async function restrictVouching(user: User, reason: string): Promise<boolean> {
  if (user.is_root) return false;            // roots are never demoted (they lose direct adds instead)
  await updateUser(user.id, { can_vouch: false });
  if (await isRestricted(user.id)) return false;
  await trustEvent(user.id, 0, RESTRICTED_PREFIX + reason);
  await notify(user.id, "vouching_restricted", { reason });
  return true;
}

// --- trust run --------------------------------------------------------------------------------
export type TrustRunResult = {
  nodes: number;
  cutoff: number;
  created_flag_ids: string[];
  clusters: { size: number; bridge_ids: string[] }[];
  opened: string[];
  log: string;
};

/** Runs graph/sybilrank.py (writes trust_score, flags, graph.json), then opens the new flags. */
export async function runTrust(opts: { autoOpen?: boolean } = {}): Promise<TrustRunResult> {
  const out = await runGraphScript("sybilrank.py", ["--json"]);
  const result = out.result as Omit<TrustRunResult, "opened" | "log">;
  const opened: string[] = [];
  if (opts.autoOpen ?? true) {
    for (const id of result.created_flag_ids) {
      await openFlag(id);
      opened.push(id);
    }
  }
  return { ...result, opened, log: out.stdout.replace(/^RESULT .*$/m, "").trim() };
}

// --- step 4: flag -> re-verify ----------------------------------------------------------------
/** Freezes every member of the flag and asks them to re-verify before the deadline. */
export async function openFlag(flagId: string): Promise<Flag> {
  const flag = await getFlag(flagId);
  if (flag.status !== "open") return flag;

  const members = (await getUsers(flag.member_ids)).filter((u) => !u.is_root && u.status !== "removed");
  const ids = members.map((u) => u.id);
  const deadline = new Date(Date.now() + REVERIFY_DEADLINE_HOURS * 3600_000).toISOString();

  if (ids.length) {
    const { error } = await sb().from("users").update({ status: "flagged", can_vouch: false }).in("id", ids);
    if (error) throw error;
  }
  await notifyMany(ids, "reverification_required", { flagId, deadline });
  await updateFlag(flagId, { status: "reverifying", deadline });
  return { ...flag, status: "reverifying", deadline };
}

async function activeFlagFor(userId: string): Promise<Flag | null> {
  const { data, error } = await sb().from("flags").select("*")
    .contains("member_ids", [userId]).in("status", ACTIVE).order("created_at", { ascending: false }).limit(1);
  if (error) throw error;
  return (data?.[0] as Flag) ?? null;
}

/** Irina calls this when a challenge with kind = "reverify" ends. */
export async function handleChallengeFinished(challenge: Pick<Challenge, "kind" | "status" | "user_a">): Promise<void> {
  if (challenge.kind !== "reverify") return;
  if (challenge.status !== "passed") return;     // failed / suspicious: they can retry until the deadline

  const user = await getUser(challenge.user_a);
  if (!user || user.status !== "flagged") return;
  const flag = await activeFlagFor(user.id);

  // Cleared: back to normal. No new vouch is created; this only lifts the flag for this person.
  const status = user.vouch_count >= VOUCHES_REQUIRED ? "member" : "pending";
  const canVouch = status === "member" && user.strikes < STRIKES_TO_RESTRICT && !(await isRestricted(user.id));
  await updateUser(user.id, { status, can_vouch: canVouch });
  await reportActivity(user.id, GATEWAY_APP_ID, "reverified"); // counts toward trust (activity.ts)
  await notify(user.id, "reverification_passed", { flagId: flag?.id ?? null });

  if (flag) {
    const members = await getUsers(flag.member_ids);
    if (!members.some((m) => m.status === "flagged")) {
      await updateFlag(flag.id, { status: "cleared", resolved_at: new Date().toISOString() });
      await runTrust(); // a verified community now seeds SybilRank (sybilrank.py: human evidence seeds)
    }
  }
}

// --- step 5: resolve and remove ---------------------------------------------------------------
export type ResolveResult = { flagId: string; status: Flag["status"]; removed: string[]; skipped?: string; report?: RemovalReport };

/** After the deadline (or with force for the demo): whoever didn't pass is confirmed fake. */
export async function resolveFlag(flagId: string, opts: { force?: boolean } = {}): Promise<ResolveResult> {
  let flag = await getFlag(flagId);
  if (!ACTIVE.includes(flag.status)) return { flagId, status: flag.status, removed: [], skipped: "already resolved" };
  if (!opts.force && flag.deadline && new Date(flag.deadline).getTime() > Date.now()) {
    return { flagId, status: flag.status, removed: [], skipped: "deadline not reached" };
  }
  if (flag.status === "open") flag = await openFlag(flagId); // never opened: freeze + notify first

  const members = await getUsers(flag.member_ids);
  const fakes = members.filter((m) => m.status === "flagged").map((m) => m.id);
  const resolved_at = new Date().toISOString();
  if (fakes.length === 0) {
    await updateFlag(flagId, { status: "cleared", resolved_at });
    await runTrust(); // a verified community now seeds SybilRank (sybilrank.py: human evidence seeds)
    return { flagId, status: "cleared", removed: [] };
  }
  await updateFlag(flagId, { status: "confirmed_fake", resolved_at });
  const report = await removeUsers(fakes, "failed re-verification");
  return { flagId, status: "confirmed_fake", removed: fakes, report };
}

// --- admin: mark accounts as AI ---------------------------------------------------------------
/** Below this many accounts an admin flag has no "bridge": it's a person, not a cluster, and the
 *  people who vouched for them are handled by the normal strike rule. Same size SybilRank uses. */
const ADMIN_FLAG_MIN_CLUSTER = 3;

/**
 * Admin says "these accounts are AI": creates a flag exactly like SybilRank would, then opens it
 * (freeze, can't vouch, asked to re-verify). From there the normal steps follow: pass -> cleared,
 * otherwise resolveFlag removes them with every cascade and penalty.
 */
export async function flagAsAI(userIds: string[]): Promise<Flag> {
  const candidates = (await getUsers(userIds)).filter((u) => !u.is_root && u.status !== "removed");
  const free: User[] = [];
  for (const u of candidates) if (!(await activeFlagFor(u.id))) free.push(u);
  if (free.length === 0) {
    throw new HttpError(400, candidates.length
      ? "Already under review: use the open flag (Force resolve) instead."
      : "Nothing to flag: roots and removed accounts can't be marked as AI.");
  }
  const ids = free.map((u) => u.id);
  const inside = new Set(ids);

  let bridgeIds: string[] = [];
  if (ids.length >= ADMIN_FLAG_MIN_CLUSTER) {
    const incoming = (await Promise.all(ids.map((id) => getVouchers(id)))).flat();
    bridgeIds = [...new Set(incoming.filter((v) => !inside.has(v.voucher_id)).map((v) => v.voucher_id))];
  }
  const avg = free.reduce((s, u) => s + (u.trust_score ?? 0), 0) / free.length;
  const { data, error } = await sb().from("flags")
    .insert({ member_ids: ids, bridge_ids: bridgeIds, avg_trust: avg, status: "open" })
    .select().single();
  if (error) throw error;
  return openFlag((data as Flag).id);
}

/** Lazy deadline check (no scheduler): call from any admin read. */
export async function resolveExpiredFlags(): Promise<ResolveResult[]> {
  const { data, error } = await sb().from("flags").select("id")
    .eq("status", "reverifying").lt("deadline", new Date().toISOString());
  if (error) throw error;
  const out: ResolveResult[] = [];
  for (const f of data ?? []) out.push(await resolveFlag(f.id));
  return out;
}

/**
 * Removes accounts: status `removed`, all their vouches revoked, everyone affected told,
 * vouch counts recomputed, penalties applied, trust recomputed. Roots are never removed.
 * `opts.rerunTrust: false` skips the SybilRank re-run (tests).
 */
export async function removeUsers(userIds: string[], reason: string, opts: { rerunTrust?: boolean } = {}): Promise<RemovalReport> {
  const report: RemovalReport = {
    removed: [], vouchesRevoked: 0, lostVouch: [], droppedToPending: [], penalized: [], restricted: [],
    rootsLostDirectAdd: [], trustRerun: false,
  };
  const targets = (await getUsers(userIds)).filter((u) => !u.is_root && u.status !== "removed");
  if (targets.length === 0) return report;
  const removed = new Set(targets.map((u) => u.id));
  const nameOf = new Map(targets.map((u) => [u.id, displayName(u.name)]));
  report.removed = [...removed];

  // who they vouched for, and whether those people were members before (to report who drops to pending)
  const outgoing = (await Promise.all(targets.map((u) => getVouchees(u.id)))).flat();
  const wasMember = new Set((await getUsers([...new Set(outgoing.map((v) => v.vouchee_id))]))
    .filter((u) => u.status === "member").map((u) => u.id));

  // 1. status removed, can't vouch
  {
    const { error } = await sb().from("users").update({ status: "removed", can_vouch: false }).in("id", [...removed]);
    if (error) throw error;
  }

  // 2. revoke every vouch they gave and received. The returned rows tell us who is affected
  //    (getVouchers/getVouchees only see active vouches, so this has to happen in one step).
  const given: Vouch[] = [];
  const received: Vouch[] = [];
  for (const u of targets) {
    given.push(...await revokeVouches({ voucherId: u.id }, `voucher removed: ${reason}`));
    received.push(...await revokeVouches({ voucheeId: u.id }, `account removed: ${reason}`));
  }

  // 3. tell them
  await notifyMany([...removed], "account_removed", { reason });

  // 4. cascade: people who had a vouch from a removed account. db.revokeVouches already recounted
  //    them (dropping them to pending below VOUCHES_REQUIRED); read the new count for the message.
  report.vouchesRevoked = given.length + received.length; // each vouch is returned once (already-revoked ones aren't)
  const lostBy = groupBy(given.filter((v) => !removed.has(v.vouchee_id)), (v) => v.vouchee_id);
  for (const [userId, lost] of lostBy) {
    const after = await getUser(userId);
    const vouchCount = after?.vouch_count ?? 0;
    report.lostVouch.push(userId);
    if (wasMember.has(userId) && after?.status === "pending") report.droppedToPending.push(userId);
    for (const v of lost) {
      await notify(userId, "vouch_revoked", {
        voucherName: nameOf.get(v.voucher_id) ?? "Someone", vouchCount, required: VOUCHES_REQUIRED,
      });
    }
  }

  // 5. penalties for the people who let them in
  await applyPenalties(received.filter((v) => !removed.has(v.voucher_id)), removed, nameOf, report);

  // 6. the graph changed
  if (opts.rerunTrust ?? true) {
    await runTrust();
    report.trustRerun = true;
  }
  return report;
}

/** Everything a removal did, so the admin page can show the consequences step by step. */
export type RemovalReport = {
  removed: string[];
  vouchesRevoked: number;
  lostVouch: string[];          // real people who lost a vouch from a removed account
  droppedToPending: string[];   // of those, members who fell below VOUCHES_REQUIRED
  penalized: { id: string; strikes: number }[];
  restricted: string[];         // newly lost vouching rights
  rootsLostDirectAdd: string[];
  trustRerun: boolean;
};

// --- step 6: penalties ------------------------------------------------------------------------
async function applyPenalties(received: Vouch[], removed: Set<string>, nameOf: Map<string, string>, report: RemovalReport): Promise<void> {
  // Bridges: outsiders who vouched someone into a flag that turned out mostly fake.
  const { data: flagRows, error } = await sb().from("flags").select("*").overlaps("member_ids", [...removed]);
  if (error) throw error;
  const bridges = new Set<string>();
  // Mostly real flags (a verified community, e.g. the village): the few who didn't re-verify are more
  // likely unreachable than fake, so fellow members who vouched for them get no strike for it.
  const realCommunities: Set<string>[] = [];
  for (const f of (flagRows ?? []) as Flag[]) {
    const members = await getUsers(f.member_ids);
    const fakeRatio = members.filter((m) => m.status === "removed").length / Math.max(1, members.length);
    if (fakeRatio >= BRIDGE_MIN_FAKE_RATIO) f.bridge_ids.forEach((b) => bridges.add(b));
    else realCommunities.push(new Set(f.member_ids));
  }
  const insideRealCommunity = (v: Vouch) => realCommunities.some((c) => c.has(v.voucher_id) && c.has(v.vouchee_id));
  received = received.filter((v) => !insideRealCommunity(v));

  const byVoucher = groupBy(received, (v) => v.voucher_id);
  const vouchers = await getUsers([...byVoucher.keys()]);
  for (const voucher of vouchers) {
    if (voucher.status === "removed") continue;
    const lost = byVoucher.get(voucher.id) ?? [];
    const strikes = voucher.strikes + lost.length;
    const penalty = voucher.trust_penalty + TRUST_PENALTY_PER_STRIKE * lost.length;
    const updated = await updateUser(voucher.id, { strikes, trust_penalty: penalty });
    report.penalized.push({ id: voucher.id, strikes: lost.length });

    for (const v of lost) {
      const voucheeName = nameOf.get(v.vouchee_id) ?? "Someone";
      await trustEvent(voucher.id, -TRUST_PENALTY_PER_STRIKE, `vouched for ${voucheeName}, who was removed`);
      await notify(voucher.id, "vouchee_removed", { voucheeName, trustDelta: TRUST_PENALTY_PER_STRIKE });
    }

    let newlyRestricted = false;
    if (bridges.has(voucher.id)) {
      newlyRestricted = await restrictVouching(updated, "You vouched for accounts that turned out to be fake.");
    } else if (strikes >= STRIKES_TO_RESTRICT) {
      newlyRestricted = await restrictVouching(updated, "Several people you vouched for were removed.");
    }
    if (newlyRestricted) report.restricted.push(voucher.id);
  }

  // Roots: never removed or demoted, but lose direct adding after 2+ of their direct adds are removed.
  for (const root of vouchers.filter((u) => u.is_root && u.can_add_directly)) {
    const { data: adds, error: e } = await sb().from("vouches").select("vouchee_id")
      .eq("voucher_id", root.id).is("challenge_id", null);
    if (e) throw e;
    const addedIds = [...new Set((adds ?? []).map((a) => a.vouchee_id as string))];
    const removedAdds = (await getUsers(addedIds)).filter((u) => u.status === "removed").length;
    if (removedAdds >= ROOT_REMOVED_ADDS_TO_REVOKE) {
      const reason = `${removedAdds} people you added were removed`;
      await updateUser(root.id, { can_add_directly: false });
      await trustEvent(root.id, 0, `direct_add_revoked: ${reason}`);
      await notify(root.id, "direct_add_revoked", { reason });
      report.rootsLostDirectAdd.push(root.id);
    }
  }
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(it);
  }
  return m;
}
