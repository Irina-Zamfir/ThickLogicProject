// End-to-end test of the network defense on a freshly seeded demo network (alin.md, "How to test").
//   npm run test:defense
// WARNING: wipes and reseeds the demo_ accounts in the Supabase project (other rows are untouched).
process.loadEnvFile(".env.local");

import { readFileSync } from "node:fs";
import path from "node:path";
import { supabaseAdmin } from "../lib/supabase";
import { runGraphScript } from "../lib/graph-runner";
import { flagAsAI, handleChallengeFinished, openFlag, removeUsers, resolveFlag, runTrust } from "../lib/defense";
import { describeSteps } from "../lib/defense-report";
import { trustExtras } from "../lib/activity";
import { BOND_MIN_PARTNERS, bondStats } from "../lib/bonds";
import { renderNotification, SAMPLE_PAYLOADS } from "../lib/notifications";
import { computeRisk, voucherWeight } from "../lib/risk";
import { VOUCHES_REQUIRED } from "../lib/constants";
import type { Flag, Notification, NotificationType, User } from "../lib/types";

type Truth = {
  roots: string[]; ring: string[]; village: string[]; hamlet: string[]; bridge: string;
  village_attach: string[]; victim: string; victim_ai_voucher: string; names: Record<string, string>;
};

const sb = supabaseAdmin();
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

async function users(ids: string[]): Promise<User[]> {
  const { data, error } = await sb.from("users").select("*").in("id", ids);
  if (error) throw error;
  return data as User[];
}
async function user(id: string): Promise<User> {
  return (await users([id]))[0];
}
async function notes(userId: string, type?: NotificationType): Promise<Notification[]> {
  let q = sb.from("notifications").select("*").eq("user_id", userId);
  if (type) q = q.eq("type", type);
  const { data, error } = await q;
  if (error) throw error;
  return data as Notification[];
}
async function activeFlags(): Promise<Flag[]> {
  const { data, error } = await sb.from("flags").select("*").in("status", ["open", "reverifying"]);
  if (error) throw error;
  return data as Flag[];
}

async function main() {
  console.log("Seeding a fresh demo network...");
  await runGraphScript("seed_demo_network.py");
  const truth: Truth = JSON.parse(readFileSync(path.resolve("..", "graph", "demo_truth.json"), "utf-8"));
  // flags from earlier runs on Irina's seed users would confuse the counts below
  await sb.from("flags").delete().in("status", ["open", "reverifying"]);

  console.log("\n1. SybilRank flags the AI ring and the bridge, no normal family");
  const run1 = await runTrust({ autoOpen: false });
  console.log("   " + run1.log.split("\n").join("\n   "));
  const flags = await activeFlags();
  const ringFlag = flags.find((f) => f.member_ids.some((m) => truth.ring.includes(m)));
  const villageFlag = flags.find((f) => f.member_ids.some((m) => truth.village.includes(m)));
  check("AI ring flagged (all 20, nothing else)", !!ringFlag && sameSet(ringFlag.member_ids, truth.ring));
  check("bridge human identified", !!ringFlag && sameSet(ringFlag.bridge_ids, [truth.bridge]),
    ringFlag ? ringFlag.bridge_ids.map((b) => truth.names[b] ?? b).join(", ") : "no ring flag");
  check(`village flagged (all ${truth.village.length})`, !!villageFlag && sameSet(villageFlag.member_ids, truth.village));
  check("no other flags (no normal family/friends/coworkers)", flags.length === 2, `${flags.length} flags`);
  if (!ringFlag || !villageFlag) throw new Error("cannot continue without both flags");

  // the hamlet: one link to the main network, but a year of bond checks proved its relationships
  const bonds = await bondStats();
  const hamletSet = new Set(truth.hamlet);
  const proven = new Map<string, number>();
  for (const [k, s] of bonds) {
    const [a, b] = k.split("|");
    if (s.confirmed && hamletSet.has(a) && hamletSet.has(b)) for (const id of [a, b]) proven.set(id, (proven.get(id) ?? 0) + 1);
  }
  check(`hamlet (${truth.hamlet.length}, one link out) not flagged: its bonds are proven`,
    !flags.some((f) => f.member_ids.some((m) => hamletSet.has(m))));
  check(`every hamlet member has ${BOND_MIN_PARTNERS}+ proven bonds`, truth.hamlet.every((id) => (proven.get(id) ?? 0) >= BOND_MIN_PARTNERS),
    `fewest ${Math.min(...truth.hamlet.map((id) => proven.get(id) ?? 0))}`);
  const hamletNow = await users(truth.hamlet);
  const hamletMin = Math.min(...hamletNow.map((u) => u.trust_score));
  check("hamlet scores above the flag cutoff (0.45) on its own bond seeds", hamletMin >= 0.45, `lowest ${hamletMin.toFixed(2)}`);
  const ringBonds = [...bonds].filter(([k, s]) => s.confirmed && k.split("|").some((id) => truth.ring.includes(id)));
  check("no AI pair has a proven bond (they tried and failed)", ringBonds.length === 0, `${ringBonds.length}`);

  console.log("\n   opening both flags");
  await openFlag(villageFlag.id);
  await openFlag(ringFlag.id);
  const frozen = await users([...truth.ring, ...truth.village]);
  check("flagged accounts frozen", frozen.every((u) => u.status === "flagged" && !u.can_vouch));
  check("each got reverification_required", (await notes(truth.ring[3], "reverification_required")).length === 1);

  const failers = truth.village.slice(-2);
  const passers = truth.village.slice(0, -2);
  console.log(`\n2. Village: ${passers.length} of ${truth.village.length} pass re-verification, resolve removes only the other 2`);
  for (const id of passers) await handleChallengeFinished({ kind: "reverify", status: "passed", user_a: id });
  check("passers are no longer flagged", (await users(passers)).every((u) => u.status !== "flagged"));
  check("passers got reverification_passed", (await notes(passers[0], "reverification_passed")).length === 1);
  const vres = await resolveFlag(villageFlag.id, { force: true });
  check("only the 2 who didn't pass are removed", sameSet(vres.removed, failers), `${vres.removed.length} removed`);
  check("village flag confirmed_fake", vres.status === "confirmed_fake");
  check("village bridges NOT restricted (flag was mostly real)",
    (await users(truth.village_attach)).every((u) => u.can_vouch));
  // the resolve re-ran SybilRank: the village is now a verified community and seeds its own trust
  const villageNow = await users(passers);
  const villageMin = Math.min(...villageNow.map((u) => u.trust_score));
  check("village passers rise above the flag cutoff (0.45) on their own community's seeds",
    villageMin >= 0.45, `lowest ${villageMin.toFixed(2)}`);
  const villageExtras = await trustExtras(passers);
  const villageRisk = villageNow.map((u) => computeRisk(u, villageExtras(u.id)));
  check("village passers' trust rose out of the 4-24 range", villageRisk.every((r) => r.trust >= 45),
    `trust ${Math.min(...villageRisk.map((r) => r.trust))}-${Math.max(...villageRisk.map((r) => r.trust))}`);
  check("no strikes for vouching for a fellow villager who didn't re-verify (flag was mostly real)",
    villageNow.every((u) => u.strikes === 0), villageNow.map((u) => u.strikes).join(","));
  const villageMembers = villageRisk.filter((_, i) => villageNow[i].status === "member");
  check("village passers who are still members are no longer high risk",
    villageMembers.length > 0 && villageMembers.every((r) => r.riskBand !== "high"),
    `${villageMembers.length} members, risk ${villageMembers.map((r) => r.risk).join(",")}; `
    + `${villageNow.length - villageMembers.length} dropped to pending (lost a vouch from a removed neighbour)`);

  console.log("\n3. Resolving the AI ring flag");
  const rres = await resolveFlag(ringFlag.id, { force: true });
  const ring = await users(truth.ring);
  check("all 20 removed", ring.every((u) => u.status === "removed"), `${ring.filter((u) => u.status === "removed").length}/20`);
  const { count: liveRingVouches } = await sb.from("vouches").select("id", { count: "exact", head: true })
    .eq("revoked", false).or(`voucher_id.in.(${truth.ring.join(",")}),vouchee_id.in.(${truth.ring.join(",")})`);
  check("all their vouches revoked", liveRingVouches === 0, `${liveRingVouches} still active`);
  const bridge = await user(truth.bridge);
  check("bridge can't vouch", !bridge.can_vouch);
  check("bridge stays a human member", bridge.status === "member");
  check("bridge got 2 vouchee_removed", (await notes(truth.bridge, "vouchee_removed")).length === 2);
  check("bridge got exactly 1 vouching_restricted", (await notes(truth.bridge, "vouching_restricted")).length === 1);
  check("bridge has strikes and a trust penalty", bridge.strikes === 2 && bridge.trust_penalty > 0,
    `strikes ${bridge.strikes}, penalty ${bridge.trust_penalty}`);
  check("ring flag confirmed_fake", rres.status === "confirmed_fake");

  console.log("\n4. A human vouched for by an AI account loses that vouch");
  const victim = await user(truth.victim);
  check("victim got vouch_revoked", (await notes(truth.victim, "vouch_revoked")).length === 1);
  check(`victim dropped to pending (${VOUCHES_REQUIRED - 1} of ${VOUCHES_REQUIRED} vouches)`,
    victim.status === "pending" && victim.vouch_count === VOUCHES_REQUIRED - 1,
    `${victim.status}, ${victim.vouch_count} vouches`);

  console.log("\n6. Running SybilRank again creates no new flag for the same cluster");
  const run2 = await runTrust({ autoOpen: false });
  check("no new flags", run2.created_flag_ids.length === 0, `${run2.created_flag_ids.length} new`);

  console.log("\n5. A root whose 2 direct adds are removed loses direct adding, stays member");
  const root = truth.roots[0];
  const { data: adds } = await sb.from("vouches").select("vouchee_id")
    .eq("voucher_id", root).is("challenge_id", null).eq("revoked", false);
  const victims = (await users((adds ?? []).map((a) => a.vouchee_id)))
    .filter((u) => !u.is_root && u.status === "member").slice(0, 2).map((u) => u.id);
  await removeUsers(victims, "test: root penalty", { rerunTrust: false });
  const r = await user(root);
  check("root can_add_directly = false", !r.can_add_directly);
  check("root still a member", r.status === "member" && r.is_root);
  check("root got direct_add_revoked", (await notes(root, "direct_add_revoked")).length === 1);

  console.log("\n8. Admin marks an ordinary member as AI: flag, then confirm, with every step after it");
  const excluded = new Set([...truth.roots, ...truth.ring, ...truth.village, ...truth.village_attach,
    truth.bridge, truth.victim, ...victims]);
  let target: User | null = null;
  let targetVouchers: string[] = [];
  let targetVouchees: string[] = [];
  for (const id of Object.keys(truth.names).filter((x) => !excluded.has(x))) {
    const u = await user(id);
    if (!u || u.status !== "member" || u.is_root) continue;
    const { data: vs } = await sb.from("vouches").select("voucher_id,vouchee_id").eq("revoked", false)
      .or(`voucher_id.eq.${id},vouchee_id.eq.${id}`);
    const inc = (vs ?? []).filter((v) => v.vouchee_id === id).map((v) => v.voucher_id as string);
    const out = (vs ?? []).filter((v) => v.voucher_id === id).map((v) => v.vouchee_id as string);
    if (inc.length > 0 && out.length > 0) { target = u; targetVouchers = inc; targetVouchees = out; break; }
  }
  if (!target) throw new Error("no ordinary member with vouchers and vouchees to mark");
  const strikesBefore = new Map((await users(targetVouchers)).map((x) => [x.id, x.strikes]));
  const aiFlag = await flagAsAI([target.id]);
  const marked = await user(target.id);
  check("marked account frozen and asked to re-verify",
    marked.status === "flagged" && !marked.can_vouch && aiFlag.status === "reverifying"
    && (await notes(target.id, "reverification_required")).length === 1);
  check("a single account gets no bridges", aiFlag.bridge_ids.length === 0);
  const refuses = async (ids: string[]) => flagAsAI(ids).then(() => false, () => true);
  check("can't mark a root as AI", await refuses([truth.roots[1]]));
  check("can't flag someone already under review", await refuses([target.id]));
  const mres = await resolveFlag(aiFlag.id, { force: true });
  const report = mres.report;
  check("confirm removes them", (await user(target.id)).status === "removed" && !!report && sameSet(report.removed, [target.id]));
  check("all their vouches (given and received) are revoked",
    !!report && report.vouchesRevoked === targetVouchers.length + targetVouchees.length, `${report?.vouchesRevoked} revoked`);
  check("people they vouched for lost that vouch", !!report && sameSet(report.lostVouch, targetVouchees));
  const strikesAfter = await users(targetVouchers);
  check("people who vouched for them got a strike",
    !!report && sameSet(report.penalized.map((p) => p.id), targetVouchers)
    && strikesAfter.every((x) => x.strikes === (strikesBefore.get(x.id) ?? 0) + 1));
  const aiSteps = await describeSteps(aiFlag, { report: report ?? null, byAdmin: true });
  check("steps are listed with names", aiSteps.length === 10 && aiSteps.every((s) => s.done)
    && aiSteps[3].detail!.includes(truth.names[target.id].split(" ")[0]), aiSteps[3].detail);

  console.log("\n7. Every notification type renders with no {placeholder} left");
  const { data: all } = await sb.from("notifications").select("type,payload").in("user_id", Object.keys(truth.names));
  const rendered = [
    ...Object.entries(SAMPLE_PAYLOADS).map(([type, payload]) => ({ type, payload })),
    ...(all ?? []),
  ].map((n) => renderNotification(n as Notification));
  const leftovers = rendered.filter((x) => /\{\w+\}|undefined|null|NaN/.test(x.title + x.body));
  check(`all ${rendered.length} rendered notifications are clean`, leftovers.length === 0, JSON.stringify(leftovers[0] ?? ""));

  console.log("\nTrust and risk (gateway proposal)");
  const base = { is_root: false, strikes: 0, can_vouch: true, trust_score: 1.0, trust_penalty: 0, status: "member" as const };
  const typical = { vouchWeight: 6, activity: 5 }; // 6 vouches from trusted members, some app use
  check("typical member (well connected, 6 trusted vouches, some activity) is low risk",
    computeRisk(base, typical).riskBand === "low", `risk ${computeRisk(base, typical).risk}`);
  check("more humans vouching = more trust",
    computeRisk(base, { ...typical, vouchWeight: 8 }).trust > computeRisk(base, typical).trust);
  const fakeVoucher = { is_root: false, trust_score: 0.08, trust_penalty: 0, status: "member" as const };
  const trustedVoucher = { ...fakeVoucher, trust_score: 1.0 };
  check("a vouch from a trusted member counts far more than one from a fake account",
    voucherWeight(trustedVoucher) === 1 && voucherWeight(fakeVoucher) < 0.15,
    `trusted ${voucherWeight(trustedVoucher)}, fake ${voucherWeight(fakeVoucher).toFixed(2)}`);
  check("roots have trust 100", computeRisk({ ...base, is_root: true, trust_score: 0.3 }).trust === 100);
  check("activity on apps raises trust, abuse lowers it",
    computeRisk(base, { ...typical, activity: 15 }).trust > computeRisk(base, typical).trust
    && computeRisk(base, { ...typical, activity: -25 }).trust < computeRisk(base, typical).trust);
  const flagged = computeRisk({ ...base, status: "flagged" }, { ...typical, activity: 20 });
  check("flagged = under_review, risk >= 80, still human", flagged.status === "under_review" && flagged.risk >= 80 && flagged.human);
  check("removed = not human", !computeRisk({ ...base, status: "removed" }).human);
  check("restricted bridge is high risk", computeRisk({ ...base, strikes: 2, can_vouch: false, trust_penalty: 0.4 }).riskBand === "high");

  console.log("\nLeaving a fresh demo network behind for the next run...");
  await runGraphScript("seed_demo_network.py");
  await sb.from("flags").delete().in("status", ["open", "reverifying"]);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
