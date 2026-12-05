// Activity on other apps: one of the three parts of trust (see risk.ts).
// Apps report WHAT happened (an event name); the gateway decides how much it's worth, with daily
// caps, so no single app can push someone's trust around. Stored in `trust_events` with the
// reason "app:<appId>:<event>", next to the penalty log, so it needs no schema change.
import "server-only";
import { supabaseAdmin } from "./supabase";

export const ACTIVITY_WINDOW_DAYS = 90;

export const ACTIVITY_EVENTS = {
  active_day:            { delta: 1,   perDay: 1, label: "Was active",                           byApps: true },
  positive_contribution: { delta: 2,   perDay: 3, label: "Contributed something others valued",  byApps: true },
  abuse_report_upheld:   { delta: -10, perDay: 2, label: "A report against them was upheld",     byApps: true },
  spam_detected:         { delta: -15, perDay: 1, label: "Posted spam",                          byApps: true },
  // gateway only: passing a re-verification challenge is strong proof of being human, and keeps
  // honest but thinly connected people (the remote village) from being locked out for good
  reverified:            { delta: 15,  perDay: 1, label: "Passed re-verification",               byApps: false },
} as const;
export type ActivityEvent = keyof typeof ACTIVITY_EVENTS;
export const GATEWAY_APP_ID = "thicklogic";

/** Events an outside app may report (not the gateway's own). */
export const isAppReportableEvent = (e: unknown): e is ActivityEvent =>
  typeof e === "string" && e in ACTIVITY_EVENTS && ACTIVITY_EVENTS[e as ActivityEvent].byApps;

const PREFIX = "app:";

/** Record one event from an app. Returns the delta applied (0 when today's cap is reached). */
export async function reportActivity(userId: string, appId: string, event: ActivityEvent): Promise<number> {
  const sb = supabaseAdmin();
  const rule = ACTIVITY_EVENTS[event];
  const reason = `${PREFIX}${appId}:${event}`;
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  const { count, error } = await sb.from("trust_events").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("reason", reason).gte("created_at", since.toISOString());
  if (error) throw error;
  if ((count ?? 0) >= rule.perDay) return 0;
  const { error: e2 } = await sb.from("trust_events").insert({ user_id: userId, delta: rule.delta, reason });
  if (e2) throw e2;
  return rule.delta;
}

/** Sum of app activity per user over the last ACTIVITY_WINDOW_DAYS (all users when ids is omitted). */
export async function activitySums(userIds?: string[]): Promise<Map<string, number>> {
  const since = new Date(Date.now() - ACTIVITY_WINDOW_DAYS * 86400_000).toISOString();
  const sums = new Map<string, number>();
  for (let from = 0; ; from += 1000) {
    let q = supabaseAdmin().from("trust_events").select("user_id,delta")
      .like("reason", `${PREFIX}%`).gte("created_at", since).range(from, from + 999);
    if (userIds) q = q.in("user_id", userIds);
    const { data, error } = await q;
    if (error) throw error;
    for (const r of data ?? []) sums.set(r.user_id, (sums.get(r.user_id) ?? 0) + Number(r.delta));
    if (!data || data.length < 1000) return sums;
  }
}
