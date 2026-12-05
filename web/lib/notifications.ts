// Notifications (Alin). Everyone calls notify(); all wording lives in renderNotification(),
// so the frontend never builds sentences itself. Supabase Realtime on `notifications` makes
// new rows show up live, so inserting the row is all "sending" means.
import "server-only";
import { supabaseAdmin } from "./supabase";
import { VOUCHES_REQUIRED } from "./constants";
import type { Notification, NotificationType } from "./types";

export type { NotificationType };

export type RenderedNotification = {
  title: string;
  body: string;
  action?: { label: string; href: string };
};

export async function notify(userId: string, type: NotificationType, payload: object = {}): Promise<void> {
  const { error } = await supabaseAdmin().from("notifications").insert({ user_id: userId, type, payload });
  if (error) throw error;
}

/** Same notification to many people in one insert (e.g. a whole flagged cluster). */
export async function notifyMany(userIds: string[], type: NotificationType, payload: object = {}): Promise<void> {
  if (userIds.length === 0) return;
  const rows = userIds.map((user_id) => ({ user_id, type, payload }));
  const { error } = await supabaseAdmin().from("notifications").insert(rows);
  if (error) throw error;
}

/** Demo accounts are stored as "demo_Ana Pop"; people should only ever see "Ana Pop". */
export function displayName(name: string | null | undefined): string {
  return (name ?? "").replace(/^demo_/, "") || "Someone";
}

const RELATION_WORDS: Record<string, string> = {
  mother: "mother", father: "father", sibling: "sibling", grandparent: "grandparent",
  cousin: "cousin", aunt_uncle: "aunt or uncle", partner: "partner", friend: "friend",
  roommate: "roommate", classmate: "classmate", teacher: "teacher", coworker: "coworker",
  neighbor: "neighbour",
};

function formatDeadline(iso: unknown): string {
  const d = typeof iso === "string" ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "the deadline";
  return d.toLocaleString("en-GB", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Bucharest",
  });
}

function str(v: unknown, fallback: string): string {
  return typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : fallback;
}

export function renderNotification(n: Pick<Notification, "type" | "payload">): RenderedNotification {
  const p = (n.payload ?? {}) as Record<string, unknown>;
  const required = str(p.required, String(VOUCHES_REQUIRED));
  const vouchCount = str(p.vouchCount, "0");

  switch (n.type) {
    case "verification_request":
      return {
        title: `${displayName(str(p.newcomerName, ""))} wants you to vouch for them`,
        body: `They say you're their ${RELATION_WORDS[str(p.relation, "")] ?? "acquaintance"}. ` +
          "Answer 5 questions together to confirm you share a life.",
        action: p.requestId ? { label: "Review request", href: `/requests/${p.requestId}` } : undefined,
      };
    case "request_declined":
      return {
        title: "Request declined",
        body: `${displayName(str(p.memberName, ""))} didn't accept. Try someone else who knows you.`,
      };
    case "request_expired":
      return { title: "Request expired", body: "Your request wasn't answered in time." };
    case "challenge_ready":
      return {
        title: "Your challenge is ready",
        body: "Get ready: 5 questions, 20 seconds each, answered separately.",
        action: p.challengeId ? { label: "Start", href: `/challenge/${p.challengeId}` } : undefined,
      };
    case "challenge_result": {
      const outcome = str(p.outcome, "failed");
      const reasons = Array.isArray(p.reasons) ? p.reasons.filter((r) => typeof r === "string") as string[] : [];
      const body = outcome === "passed"
        ? reasons[0] ?? "Your answers showed a shared life."
        : outcome === "suspicious"
          ? reasons[0] ?? "Your answers were identical, which real memories never are."
          : reasons.join(" ") || "Your answers didn't show enough shared memories.";
      return {
        title: outcome === "passed" ? "Passed" : "Not passed",
        body,
        action: p.challengeId ? { label: "See results", href: `/challenge/${p.challengeId}` } : undefined,
      };
    }
    case "vouch_confirmed":
      return {
        title: `${displayName(str(p.voucherName, ""))} vouched for you`,
        body: `${vouchCount} of ${required} vouches.`,
      };
    case "became_member":
      return {
        title: "Welcome. You're human.",
        body: "People who remember you vouched for you. You can now vouch for others.",
      };
    case "reverification_required":
      return {
        title: "Please re-verify your account",
        body: "Your connections look unusual. Pass a challenge with someone outside your usual circle " +
          `before ${formatDeadline(p.deadline)}.`,
        action: { label: "Re-verify", href: "/reverify" },
      };
    case "reverification_passed":
      return { title: "You're verified again", body: "Thanks. Your account is back to normal." };
    case "account_removed":
      return { title: "Your account was removed", body: "It couldn't be re-verified." };
    case "vouchee_removed": {
      const delta = Number(p.trustDelta);
      const pct = Number.isFinite(delta) ? `${Math.round(Math.abs(delta) * 100)}%` : "a little";
      return {
        title: "Someone you vouched for was removed",
        body: `${displayName(str(p.voucheeName, ""))} turned out not to be who they claimed. ` +
          `Your trust went down by ${pct}.`,
      };
    }
    case "vouching_restricted":
      return {
        title: "You can't vouch for new people",
        body: str(p.reason, "Several people you vouched for were removed."),
      };
    case "direct_add_revoked":
      return {
        title: "Direct adding paused",
        body: "Several people you added were removed. You're still verified, but new people must go through vouching.",
      };
    case "vouch_revoked":
      return {
        title: "You lost a vouch",
        body: `${displayName(str(p.voucherName, ""))} was removed, so their vouch no longer counts. ` +
          `You have ${vouchCount} of ${required}.`,
      };
    default: {
      const unknownType: never = n.type;
      return { title: "Notification", body: String(unknownType) };
    }
  }
}

/** Sample payloads for every type (used by the tests to check no {placeholder} survives). */
export const SAMPLE_PAYLOADS: Record<NotificationType, Record<string, unknown>> = {
  verification_request: { requestId: "r1", newcomerName: "demo_Ana Pop", relation: "aunt_uncle" },
  request_declined: { requestId: "r1", memberName: "Ion Rusu" },
  request_expired: { requestId: "r1" },
  challenge_ready: { challengeId: "c1" },
  challenge_result: { challengeId: "c1", outcome: "failed", reasons: ["Only common answers matched: no shared memories found"] },
  vouch_confirmed: { voucherName: "Ion Rusu", vouchCount: 2, required: 3 },
  became_member: {},
  reverification_required: { flagId: "f1", deadline: "2026-12-07T12:00:00Z" },
  reverification_passed: {},
  account_removed: { reason: "failed re-verification" },
  vouchee_removed: { voucheeName: "Ana Pop", trustDelta: 0.2 },
  vouching_restricted: { reason: "You vouched for accounts that turned out to be fake." },
  direct_add_revoked: { reason: "2 people you added were removed" },
  vouch_revoked: { voucherName: "Ana Pop", vouchCount: 2, required: 3 },
};
