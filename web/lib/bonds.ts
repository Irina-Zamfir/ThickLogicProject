// Bond checks: relationships proven over time (decision 9, graph/sybilrank.py).
// Now and then, at a random time, two people linked by a vouch answer the same short questions
// about their shared life (Raisa's question bank and scoring). Each outcome is logged for both of
// them in trust_events as "bond:<passed|failed|suspicious>:<other person's id>", so it needs no
// schema change. SybilRank counts confirmed bonds as human evidence: a remote community that keeps
// proving its bonds counts as human on its own and isn't flagged.
import "server-only";
import { supabaseAdmin } from "./supabase";

// mirrors graph/sybilrank.py: "Don't change silently" (team to confirm)
export const BOND_DAYS = 365;
export const BOND_CONFIRM_CHECKS = 3;
export const BOND_MIN_SPAN_DAYS = 30;
export const BOND_MAX_FAIL_RATIO = 1 / 3;
export const BOND_MIN_PARTNERS = 2;
const PREFIX = "bond:";

export type BondOutcome = "passed" | "failed" | "suspicious";
export type BondStat = { passed: number; failed: number; confirmed: boolean };
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Same rule as sybilrank.bond_confirmed: enough passes, spread over time, few failures. */
export function bondConfirmed(passedDays: string[], failed: number): boolean {
  if (passedDays.length < BOND_CONFIRM_CHECKS || failed > passedDays.length * BOND_MAX_FAIL_RATIO) return false;
  const sorted = [...passedDays].sort();
  const span = (Date.parse(sorted[sorted.length - 1]) - Date.parse(sorted[0])) / 86400_000;
  return span >= BOND_MIN_SPAN_DAYS;
}

/** Per checked pair (pairKey): passed and failed check days in the last BOND_DAYS, and whether confirmed. */
export async function bondStats(): Promise<Map<string, BondStat>> {
  const since = new Date(Date.now() - BOND_DAYS * 86400_000).toISOString();
  // a check is logged for both people, and several checks on one day count once: dedupe by day
  const days = new Map<string, { passed: Set<string>; failed: Set<string> }>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabaseAdmin().from("trust_events").select("user_id,reason,created_at")
      .like("reason", `${PREFIX}%`).gte("created_at", since).order("id").range(from, from + 999);
    if (error) throw error;
    for (const r of data ?? []) {
      const [, outcome, other] = r.reason.split(":");
      if (!other || other === r.user_id) continue;
      const k = pairKey(r.user_id, other);
      if (!days.has(k)) days.set(k, { passed: new Set(), failed: new Set() });
      days.get(k)![outcome === "passed" ? "passed" : "failed"].add(r.created_at.slice(0, 10));
    }
    if (!data || data.length < 1000) break;
  }
  const out = new Map<string, BondStat>();
  for (const [k, d] of days) {
    out.set(k, { passed: d.passed.size, failed: d.failed.size, confirmed: bondConfirmed([...d.passed], d.failed.size) });
  }
  return out;
}

/**
 * Record one bond check's outcome for both people. For the challenge flow to call once a random
 * bond check is scored (ScoreResult.outcome). Refuses pairs not linked by an active vouch.
 */
export async function recordBondCheck(a: string, b: string, outcome: BondOutcome): Promise<void> {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID.test(a) || !UUID.test(b)) throw new Error("bond check: user ids must be UUIDs"); // they go into a filter string
  if (a === b) throw new Error("a bond check needs two different people");
  const sb = supabaseAdmin();
  const { count, error } = await sb.from("vouches").select("id", { count: "exact", head: true }).eq("revoked", false)
    .or(`and(voucher_id.eq.${a},vouchee_id.eq.${b}),and(voucher_id.eq.${b},vouchee_id.eq.${a})`);
  if (error) throw error;
  if (!count) throw new Error("bond checks are only for two people linked by an active vouch");
  const { error: e2 } = await sb.from("trust_events").insert([
    { user_id: a, delta: 0, reason: `${PREFIX}${outcome}:${b}` },
    { user_id: b, delta: 0, reason: `${PREFIX}${outcome}:${a}` },
  ]);
  if (e2) throw e2;
}
