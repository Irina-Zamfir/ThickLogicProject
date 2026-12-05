// Join requests (step 3) and, later, challenge sessions (step 4). See irina.md.
import "server-only";
import { supabaseAdmin } from "./supabase";
import { getUser, getUserByPublicId } from "./db";
import { HttpError } from "./http";
import { notify } from "./notifications";
import { REQUEST_TTL_HOURS } from "./constants";
import { isRelationType } from "./validate";
import type { JoinRequest, RelationType, RequestKind, User } from "./types";

const RETRY_COOLDOWN_HOURS = 24; // after a failed challenge, not the same member again for 24h
const HOUR_MS = 3_600_000;

function fail(action: string, error: { message: string }): never {
  throw new Error(`challenges.${action}: ${error.message}`);
}

// ---------------------------------------------------------------------------
// Expiry: no background workers, so expire lazily whenever requests are read.
// ---------------------------------------------------------------------------

/** Marks pending requests past expires_at as expired and notifies the newcomer once. */
export async function expireStaleRequests<T extends JoinRequest>(requests: T[]): Promise<T[]> {
  const now = Date.now();
  const out: T[] = [];
  for (const r of requests) {
    if (r.status !== "pending" || new Date(r.expires_at).getTime() >= now) {
      out.push(r);
      continue;
    }
    // conditional update: only the first caller flips it, so the notification goes out once
    const { data, error } = await supabaseAdmin()
      .from("join_requests")
      .update({ status: "expired" })
      .eq("id", r.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (error) fail("expireStaleRequests", error);
    if (data) await notify(r.newcomer_id, "request_expired", { requestId: r.id });
    out.push({ ...r, status: "expired" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createJoinRequest(input: {
  kind: RequestKind;
  newcomerId: string;
  memberPublicId: string;
  relation: RelationType;
}): Promise<JoinRequest> {
  const db = supabaseAdmin();

  // 1. The member exists and is allowed to vouch.
  const member = await getUserByPublicId(input.memberPublicId);
  if (!member) throw new HttpError(404, `No member with ID ${input.memberPublicId}`);
  if (member.status !== "member") throw new HttpError(403, `${member.name} is not a member, so they can't vouch`);
  if (!member.can_vouch) throw new HttpError(403, `${member.name} can't vouch for anyone right now`);
  if (member.invites_left <= 0) throw new HttpError(403, `${member.name} has no invites left`);

  // 2. Not yourself.
  if (member.id === input.newcomerId) throw new HttpError(400, "You can't ask yourself to vouch");

  // 3. The newcomer is in the right state for this kind of request.
  const newcomer = await getUser(input.newcomerId);
  if (!newcomer) throw new HttpError(404, "Newcomer not found");
  if (input.kind === "join" && newcomer.status !== "pending") {
    throw new HttpError(409, newcomer.status === "member"
      ? "You are already a member"
      : `Your account is ${newcomer.status}, so you can't ask for a join vouch`);
  }
  if (input.kind === "reverify") {
    if (newcomer.status !== "flagged") throw new HttpError(409, "Only flagged accounts can ask for re-verification");
    // a fake can't re-verify through another fake from the same flagged group
    const { data: flags, error } = await db
      .from("flags")
      .select("member_ids")
      .in("status", ["open", "reverifying"])
      .contains("member_ids", [newcomer.id]);
    if (error) fail("createJoinRequest.flags", error);
    if ((flags ?? []).some((f) => (f.member_ids as string[]).includes(member.id))) {
      throw new HttpError(403, `${member.name} is in the same flagged group, so they can't re-verify you`);
    }
  }

  // 4a. No active vouch already.
  const { data: vouch, error: vouchErr } = await db
    .from("vouches")
    .select("id")
    .eq("voucher_id", member.id)
    .eq("vouchee_id", newcomer.id)
    .eq("revoked", false)
    .maybeSingle();
  if (vouchErr) fail("createJoinRequest.vouches", vouchErr);
  if (vouch) throw new HttpError(409, `${member.name} has already vouched for you`);

  // 4b. No open request between them (expire stale ones first).
  const { data: open, error: openErr } = await db
    .from("join_requests")
    .select("*")
    .eq("newcomer_id", newcomer.id)
    .eq("member_id", member.id)
    .in("status", ["pending", "accepted"]);
  if (openErr) fail("createJoinRequest.open", openErr);
  const stillOpen = (await expireStaleRequests((open ?? []) as JoinRequest[]))
    .filter((r) => r.status === "pending" || r.status === "accepted");
  if (stillOpen.length > 0) throw new HttpError(409, `You already have an open request with ${member.name}`);

  // 4c. Not the same member again within 24h of a failed challenge.
  const { count: recentFails, error: failErr } = await db
    .from("challenges")
    .select("id", { count: "exact", head: true })
    .eq("user_a", newcomer.id)
    .eq("user_b", member.id)
    .in("status", ["failed", "suspicious"])
    .gte("created_at", new Date(Date.now() - RETRY_COOLDOWN_HOURS * HOUR_MS).toISOString());
  if (failErr) fail("createJoinRequest.cooldown", failErr);
  if (recentFails) {
    throw new HttpError(429, `Your last challenge with ${member.name} didn't pass. Try someone else, or ask them again in 24 hours`);
  }

  // 5. Valid relation (routes validate too; this protects direct callers).
  if (!isRelationType(input.relation)) throw new HttpError(400, `Unknown relation "${input.relation}"`);

  const { data, error } = await db
    .from("join_requests")
    .insert({
      kind: input.kind,
      newcomer_id: newcomer.id,
      member_id: member.id,
      relation_type: input.relation,
      expires_at: new Date(Date.now() + REQUEST_TTL_HOURS * HOUR_MS).toISOString(),
    })
    .select()
    .single();
  if (error) {
    // unique index join_requests_one_open_idx: a parallel request won the race
    if (error.code === "23505") throw new HttpError(409, `You already have an open request with ${member.name}`);
    fail("createJoinRequest.insert", error);
  }
  const request = data as JoinRequest;

  await notify(member.id, "verification_request", {
    requestId: request.id,
    newcomerName: newcomer.name,
    relation: input.relation,
  });
  return request;
}

// ---------------------------------------------------------------------------
// Incoming / decline
// ---------------------------------------------------------------------------

export type IncomingRequest = JoinRequest & { newcomer: { public_id: string; name: string } };

/** Pending requests waiting for this member's answer (stale ones are expired on the way). */
export async function listIncomingRequests(memberId: string): Promise<IncomingRequest[]> {
  const { data, error } = await supabaseAdmin()
    .from("join_requests")
    .select("*, newcomer:users!join_requests_newcomer_id_fkey(public_id, name)")
    .eq("member_id", memberId)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  if (error) fail("listIncomingRequests", error);
  const fresh = await expireStaleRequests((data ?? []) as IncomingRequest[]);
  return fresh.filter((r) => r.status === "pending");
}

/** Shared by decline and (step 4) accept: a pending, unexpired request addressed to this member. */
export async function getPendingRequestFor(requestId: string, member: User): Promise<JoinRequest> {
  const { data, error } = await supabaseAdmin()
    .from("join_requests")
    .select("*")
    .eq("id", requestId)
    .maybeSingle();
  if (error) fail("getPendingRequestFor", error);
  if (!data || data.member_id !== member.id) throw new HttpError(404, "Request not found");
  const [request] = await expireStaleRequests([data as JoinRequest]);
  if (request.status !== "pending") throw new HttpError(409, `This request is already ${request.status}`);
  return request;
}

export async function declineJoinRequest(requestId: string, member: User): Promise<JoinRequest> {
  await getPendingRequestFor(requestId, member);
  const { data, error } = await supabaseAdmin()
    .from("join_requests")
    .update({ status: "declined" })
    .eq("id", requestId)
    .eq("status", "pending") // lost a race with accept/expire -> no row
    .select()
    .maybeSingle();
  if (error) fail("declineJoinRequest", error);
  if (!data) throw new HttpError(409, "This request was just answered or expired");
  const request = data as JoinRequest;
  await notify(request.newcomer_id, "request_declined", { requestId, memberName: member.name });
  return request;
}
