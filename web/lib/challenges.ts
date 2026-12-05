// Join requests (step 3) and, later, challenge sessions (step 4). See irina.md.
import "server-only";
import { supabaseAdmin } from "./supabase";
import { getUser, getUserByPublicId } from "./db";
import { HttpError } from "./http";
import { displayName, notify } from "./notifications";
import {
  ANSWER_SLOTS, GRACE_SECONDS, INVITES_PER_MEMBER, REQUEST_TTL_HOURS, SECONDS_PER_QUESTION,
  START_COUNTDOWN_SECONDS, VOUCHES_REQUIRED,
} from "./constants";
import { handleChallengeFinished } from "./defense";
import { isRelationType } from "./validate";
import { generateQuestions, scoreChallenge } from "./verification";
import type {
  Challenge, ChallengeStatus, JoinRequest, Question, RelationType, RequestKind, ScoreResult, User,
} from "./types";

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
  //     A fail caused by the AI being down (result.error = "scoring_unavailable") doesn't count.
  const { count: recentFails, error: failErr } = await db
    .from("challenges")
    .select("id", { count: "exact", head: true })
    .eq("user_a", newcomer.id)
    .eq("user_b", member.id)
    .in("status", ["failed", "suspicious"])
    .or("result->>error.is.null,result->>error.neq.scoring_unavailable")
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

// ---------------------------------------------------------------------------
// Step 4b: accept -> create the challenge
// ---------------------------------------------------------------------------

/** What participants may see about a challenge: never the questions list or ai_guesses. */
export type ChallengeView = {
  id: string;
  kind: RequestKind;
  status: ChallengeStatus;
  relation: RelationType;
  newcomer: { id: string; ready: boolean };
  member: { id: string; ready: boolean };
  startedAt: string | null;
  questionCount: number;
  createdAt: string;
};

export function toChallengeView(c: Challenge): ChallengeView {
  return {
    id: c.id,
    kind: c.kind,
    status: c.status,
    relation: c.relation_type,
    newcomer: { id: c.user_a, ready: c.user_a_ready_at !== null },
    member: { id: c.user_b, ready: c.user_b_ready_at !== null },
    startedAt: c.started_at,
    questionCount: c.questions.length,
    createdAt: c.created_at,
  };
}

/**
 * The member accepts: generate the questions, mark the request accepted (only once, even if
 * accept is clicked twice), create the challenge in "waiting" and tell both people it's ready.
 */
export async function acceptJoinRequest(requestId: string, member: User): Promise<Challenge> {
  const db = supabaseAdmin();
  const request = await getPendingRequestFor(requestId, member);
  if (member.status !== "member" || !member.can_vouch) {
    throw new HttpError(403, "You can't vouch for anyone right now");
  }
  const newcomer = await getUser(request.newcomer_id);
  if (!newcomer) throw new HttpError(404, "Newcomer not found");

  // Generate first: if this fails, the request is still pending and can be accepted again.
  const { questions, aiGuesses } = await generateQuestions({
    relation: request.relation_type,
    community: newcomer.community,
    kind: request.kind,
    names: { newcomer: displayName(newcomer.name), member: displayName(member.name) },
  });

  const { data: flipped, error: flipErr } = await db
    .from("join_requests")
    .update({ status: "accepted" })
    .eq("id", request.id)
    .eq("status", "pending") // a parallel accept/decline/expire wins -> no row
    .select("id")
    .maybeSingle();
  if (flipErr) fail("acceptJoinRequest.flip", flipErr);
  if (!flipped) throw new HttpError(409, "This request was just answered or expired");

  const { data, error } = await db
    .from("challenges")
    .insert({
      join_request_id: request.id,
      kind: request.kind,
      user_a: newcomer.id,
      user_b: member.id,
      relation_type: request.relation_type,
      questions,
      ai_guesses: aiGuesses,
      status: "waiting",
    })
    .select()
    .single();
  if (error) {
    // put the request back so the member can try again
    await db.from("join_requests").update({ status: "pending" }).eq("id", request.id).eq("status", "accepted");
    fail("acceptJoinRequest.insert", error);
  }
  const challenge = data as Challenge;

  await Promise.all([
    notify(newcomer.id, "challenge_ready", { challengeId: challenge.id }),
    notify(member.id, "challenge_ready", { challengeId: challenge.id }),
  ]);
  return challenge;
}

// ---------------------------------------------------------------------------
// Step 4c-4f: ready -> synced start -> one question at a time -> answers -> score
// ---------------------------------------------------------------------------

const QUESTION_MS = SECONDS_PER_QUESTION * 1000;
const GRACE_MS = GRACE_SECONDS * 1000;
const MAX_ANSWER_LENGTH = 80;

/** The challenge, if this user is one of its two people (404 otherwise, so ids can't be probed). */
export async function getChallengeFor(challengeId: string, user: User): Promise<Challenge> {
  const { data, error } = await supabaseAdmin()
    .from("challenges")
    .select("*")
    .eq("id", challengeId)
    .maybeSingle();
  if (error) fail("getChallengeFor", error);
  const c = data as Challenge | null;
  if (!c || (c.user_a !== user.id && c.user_b !== user.id)) throw new HttpError(404, "Challenge not found");
  return c;
}

/**
 * Supabase Realtime broadcast on channel `challenge:<id>`. Best effort: clients also poll
 * /current, so a lost message only costs a moment, never the challenge.
 */
async function broadcast(challengeId: string, event: string, payload: object): Promise<void> {
  const channel = supabaseAdmin().channel(`challenge:${challengeId}`);
  try {
    await channel.httpSend(event, payload);
  } catch (err) {
    console.warn(`[challenge ${challengeId}] broadcast "${event}" failed:`, err);
  } finally {
    await supabaseAdmin().removeChannel(channel);
  }
}

function windowOf(c: Challenge, index: number): { start: number; end: number } {
  const start = new Date(c.started_at as string).getTime() + index * QUESTION_MS;
  return { start, end: start + QUESTION_MS };
}

// --- 4c: ready + synced start ---------------------------------------------------------------

/** Marks the caller ready. When both are, sets started_at = now + countdown and broadcasts "start". */
export async function markReady(challengeId: string, user: User): Promise<Challenge> {
  const db = supabaseAdmin();
  const c = await getChallengeFor(challengeId, user);
  if (c.status === "running") return c; // already started: clicking ready again is harmless
  if (c.status !== "waiting") throw new HttpError(409, `This challenge is already ${c.status}`);

  const column = c.user_a === user.id ? "user_a_ready_at" : "user_b_ready_at";
  if (c[column] === null) {
    const { error } = await db
      .from("challenges")
      .update({ [column]: new Date().toISOString() })
      .eq("id", c.id)
      .eq("status", "waiting")
      .is(column, null);
    if (error) fail("markReady", error);
    await broadcast(c.id, "ready", { userId: user.id });
  }

  // Start only if both are ready; the status condition makes sure it starts exactly once.
  const startedAt = new Date(Date.now() + START_COUNTDOWN_SECONDS * 1000).toISOString();
  const { data: started, error: startErr } = await db
    .from("challenges")
    .update({ status: "running", started_at: startedAt })
    .eq("id", c.id)
    .eq("status", "waiting")
    .not("user_a_ready_at", "is", null)
    .not("user_b_ready_at", "is", null)
    .select()
    .maybeSingle();
  if (startErr) fail("markReady.start", startErr);
  if (started) {
    await broadcast(c.id, "start", {
      startedAt,
      secondsPerQuestion: SECONDS_PER_QUESTION,
      questionCount: c.questions.length,
    });
    return started as Challenge;
  }
  return getChallengeFor(challengeId, user);
}

// --- 4d: the current question -----------------------------------------------------------------

export type PublicQuestion = Pick<Question, "id" | "text" | "level" | "answerType">;

export type CurrentState = { serverNow: string } & (
  | { phase: "waiting"; challenge: ChallengeView }
  | { phase: "countdown"; startsAt: string; startsInMs: number; total: number }
  | {
      phase: "question";
      index: number;
      total: number;
      question: PublicQuestion;
      endsAt: string;
      secondsLeft: number;
      myAnswers: string[] | null; // what I already submitted for this question (survives a refresh)
    }
  | { phase: "scoring" }
  | { phase: "done"; status: ChallengeStatus; score: number | null; result: ScoreResult | null }
);

/** Only ever the ONE current question: never the list, never ai_guesses. */
export async function getCurrentState(challengeId: string, user: User): Promise<CurrentState> {
  let c = await getChallengeFor(challengeId, user);
  c = await maybeFinish(c); // lazy: the last window may have closed since the last request

  const now = Date.now();
  const serverNow = new Date(now).toISOString();
  const total = c.questions.length;

  if (c.status === "waiting") return { serverNow, phase: "waiting", challenge: toChallengeView(c) };
  if (c.status === "scoring") return { serverNow, phase: "scoring" };
  if (c.status !== "running") {
    return { serverNow, phase: "done", status: c.status, score: c.score, result: c.result };
  }

  const startMs = new Date(c.started_at as string).getTime();
  if (now < startMs) {
    return { serverNow, phase: "countdown", startsAt: c.started_at as string, startsInMs: startMs - now, total };
  }
  const index = Math.min(Math.floor((now - startMs) / QUESTION_MS), total - 1);
  const { end } = windowOf(c, index);
  const q = c.questions[index];

  const { data: mine, error } = await supabaseAdmin()
    .from("answers")
    .select("answers")
    .eq("challenge_id", c.id)
    .eq("user_id", user.id)
    .eq("question_id", q.id)
    .maybeSingle();
  if (error) fail("getCurrentState.answers", error);

  return {
    serverNow,
    phase: "question",
    index,
    total,
    question: { id: q.id, text: q.text, level: q.level, answerType: q.answerType },
    endsAt: new Date(end).toISOString(),
    secondsLeft: Math.max(0, Math.ceil((end - now) / 1000)),
    myAnswers: (mine?.answers as string[] | undefined) ?? null,
  };
}

// --- 4e: answers ------------------------------------------------------------------------------

/** Trim, cap at 80 chars, always exactly 3 slots (missing/non-text slots become ""). */
function cleanAnswers(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  return Array.from({ length: ANSWER_SLOTS }, (_, i) =>
    typeof list[i] === "string" ? (list[i] as string).trim().slice(0, MAX_ANSWER_LENGTH) : ""
  );
}

export async function submitAnswers(
  challengeId: string,
  user: User,
  questionId: string,
  rawAnswers: unknown
): Promise<{ questionId: string; answers: string[] }> {
  let c = await getChallengeFor(challengeId, user);
  c = await maybeFinish(c);
  if (c.status === "waiting") throw new HttpError(409, "The challenge hasn't started yet");
  if (c.status !== "running") throw new HttpError(409, "The challenge is over");

  const index = c.questions.findIndex((q) => q.id === questionId);
  if (index === -1) throw new HttpError(400, "This question isn't part of the challenge");
  const { start, end } = windowOf(c, index);
  const now = Date.now();
  if (now < start) throw new HttpError(409, "This question isn't open yet");
  if (now > end + GRACE_MS) throw new HttpError(409, "Time's up for this question");

  const answers = cleanAnswers(rawAnswers);
  // one row per user per question; resubmitting inside the window overwrites it
  const { error } = await supabaseAdmin()
    .from("answers")
    .upsert(
      { challenge_id: c.id, user_id: user.id, question_id: questionId, answers, submitted_at: new Date().toISOString() },
      { onConflict: "challenge_id,user_id,question_id" }
    );
  if (error) fail("submitAnswers", error);

  await maybeFinish(c); // both may have answered everything now
  return { questionId, answers };
}

// --- 4f: finish + score -----------------------------------------------------------------------

const SCORING_UNAVAILABLE: ScoreResult = {
  results: [],
  score: 0,
  outcome: "failed",
  reasons: ["We couldn't score the answers right now. Please try again."],
  error: "scoring_unavailable",
};

/**
 * Lazy finish, called on every /current and every answer. Finishes when both people answered
 * all questions or the last window (+ grace) has closed. Scores exactly once.
 */
async function maybeFinish(c: Challenge): Promise<Challenge> {
  if (c.status !== "running") return c;
  const db = supabaseAdmin();
  const total = c.questions.length;

  const lastClosed = Date.now() > windowOf(c, total - 1).end + GRACE_MS;
  if (!lastClosed) {
    const { count, error } = await db
      .from("answers")
      .select("id", { count: "exact", head: true })
      .eq("challenge_id", c.id);
    if (error) fail("maybeFinish.count", error);
    if ((count ?? 0) < total * 2) return c; // still answering
  }

  // Only one caller gets the row back: everyone else sees "scoring" and waits for the result.
  const { data: claimed, error: claimErr } = await db
    .from("challenges")
    .update({ status: "scoring" })
    .eq("id", c.id)
    .eq("status", "running")
    .select()
    .maybeSingle();
  if (claimErr) fail("maybeFinish.claim", claimErr);
  if (!claimed) {
    const { data } = await db.from("challenges").select("*").eq("id", c.id).single();
    return data as Challenge;
  }

  // Build [5][3] for each person; a question someone didn't answer counts as ["","",""].
  const { data: rows, error: rowsErr } = await db
    .from("answers")
    .select("user_id, question_id, answers")
    .eq("challenge_id", c.id);
  if (rowsErr) fail("maybeFinish.answers", rowsErr);
  const grid = (userId: string) =>
    c.questions.map((q) => {
      const row = (rows ?? []).find((r) => r.user_id === userId && r.question_id === q.id);
      return row ? cleanAnswers(row.answers) : Array<string>(ANSWER_SLOTS).fill("");
    });

  let result: ScoreResult;
  try {
    result = await scoreChallenge({
      questions: c.questions,
      aiGuesses: c.ai_guesses,
      relation: c.relation_type,
      answersA: grid(c.user_a),
      answersB: grid(c.user_b),
    });
  } catch (err) {
    console.error(`[challenge ${c.id}] scoring crashed:`, err);
    result = SCORING_UNAVAILABLE;
  }

  const { data: saved, error: saveErr } = await db
    .from("challenges")
    .update({ status: result.outcome, score: result.score, result })
    .eq("id", c.id)
    .select()
    .single();
  if (saveErr) fail("maybeFinish.save", saveErr);
  const finished = saved as Challenge;

  // Privacy: the raw answers are gone; only the score and the result stay.
  const { error: delErr } = await db.from("answers").delete().eq("challenge_id", c.id);
  if (delErr) fail("maybeFinish.delete", delErr);

  // The request is done either way, so it no longer blocks a new request between these two.
  if (c.join_request_id) {
    await db.from("join_requests").update({ status: "completed" }).eq("id", c.join_request_id);
  }

  await broadcast(c.id, "result", { status: finished.status, score: finished.score });
  await Promise.all([
    notify(c.user_a, "challenge_result", { challengeId: c.id, outcome: result.outcome, reasons: result.reasons }),
    notify(c.user_b, "challenge_result", { challengeId: c.id, outcome: result.outcome, reasons: result.reasons }),
  ]);
  if (finished.kind === "reverify") await handleChallengeFinished(finished); // Alin takes it from here

  return finished;
}

// ---------------------------------------------------------------------------
// Step 5: the member confirms the vouch (a pass is evidence, not an obligation)
// ---------------------------------------------------------------------------

export type VouchConfirmation = { vouchCount: number; required: number; becameMember: boolean };

const CONFIRM_ERRORS: Record<string, [number, string]> = {
  NOT_YOUR_CHALLENGE: [403, "Only the member who was asked can confirm this vouch"],
  NOT_CONFIRMABLE: [409, "Only a passed join challenge can be confirmed"],
  CANNOT_VOUCH: [403, "You can't vouch for anyone right now"],
  NO_INVITES_LEFT: [403, "You have no invites left"],
  ALREADY_VOUCHED: [409, "You already vouched for this person"],
};

/**
 * One transaction in Postgres (confirm_vouch): vouch + relation + invite - 1 + recount
 * + promotion at VOUCHES_REQUIRED + request completed. Then the newcomer is notified.
 */
export async function confirmVouch(challengeId: string, member: User): Promise<VouchConfirmation> {
  const c = await getChallengeFor(challengeId, member); // 404 for outsiders
  if (c.user_b !== member.id) throw new HttpError(403, CONFIRM_ERRORS.NOT_YOUR_CHALLENGE[1]);

  const { data, error } = await supabaseAdmin().rpc("confirm_vouch", {
    p_challenge_id: c.id,
    p_member_id: member.id,
    p_vouches_required: VOUCHES_REQUIRED,
    p_invites_per_member: INVITES_PER_MEMBER,
  });
  if (error) {
    const known = Object.keys(CONFIRM_ERRORS).find((code) => error.message.includes(code));
    if (known) throw new HttpError(...CONFIRM_ERRORS[known]);
    if (error.code === "23505") throw new HttpError(409, CONFIRM_ERRORS.ALREADY_VOUCHED[1]); // parallel confirm
    fail("confirmVouch", error);
  }

  const r = data as { newcomer_id: string; vouch_count: number; became_member: boolean };
  await notify(r.newcomer_id, "vouch_confirmed", {
    voucherName: displayName(member.name),
    vouchCount: r.vouch_count,
    required: VOUCHES_REQUIRED,
  });
  if (r.became_member) await notify(r.newcomer_id, "became_member", {});

  return { vouchCount: r.vouch_count, required: VOUCHES_REQUIRED, becameMember: r.became_member };
}
