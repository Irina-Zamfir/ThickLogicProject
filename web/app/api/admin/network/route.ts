// GET /api/admin/network: everything the network page needs in one call.
// Users (with risk and confirmed bonds), active vouches (with bridge marks and bond checks) and all flags.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { computeRisk, voucherWeight, vouchWeights } from "@/lib/risk";
import { activitySums } from "@/lib/activity";
import { bondStats, pairKey } from "@/lib/bonds";
import { getLargeNetwork } from "@/lib/large-network";
import { displayName } from "@/lib/notifications";
import { supabaseAdmin } from "@/lib/supabase";
import type { Flag, UserWithTrust, Vouch } from "@/lib/types";

async function fetchAll<T>(table: string, columns: string, filter?: (q: any) => any): Promise<T[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabaseAdmin().from(table).select(columns).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...(data as T[]));
    if (!data || data.length < 1000) return out;
  }
}

export async function GET(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    // ?db=large: the generated 3000-account test network (read-only, no database)
    if (new URL(req.url).searchParams.get("db") === "large") return Response.json(await getLargeNetwork());
    const [users, vouches, flags, activity, bonds] = await Promise.all([
      fetchAll<UserWithTrust>("users_with_trust", "*"),
      fetchAll<Vouch>("vouches", "voucher_id,vouchee_id,relation_type,challenge_id", (q) => q.eq("revoked", false)),
      fetchAll<Flag>("flags", "*", (q) => q.order("created_at", { ascending: false })),
      activitySums(),
      bondStats(),
    ]);
    // confirmed bonds per person: only pairs still linked by an active vouch (as in sybilrank.bond_evidence)
    const linked = new Set(vouches.map((v) => pairKey(v.voucher_id, v.vouchee_id)));
    const bondCount = new Map<string, number>();
    for (const [k, s] of bonds) {
      if (!s.confirmed || !linked.has(k)) continue;
      for (const id of k.split("|")) bondCount.set(id, (bondCount.get(id) ?? 0) + 1);
    }

    const active = flags.filter((f) => f.status === "open" || f.status === "reverifying");
    const flagOf = new Map<string, string>();
    for (const f of active) for (const m of f.member_ids) flagOf.set(m, f.id);
    const bridgeEdge = new Set(active.flatMap((f) => f.bridge_ids.flatMap((b) => f.member_ids.map((m) => `${b}>${m}`))));
    const byId = new Map(users.map((u) => [u.id, u]));
    const weights = vouchWeights(vouches, byId);

    return Response.json({
      generated_at: new Date().toISOString(),
      users: users.map((u) => {
        const r = computeRisk(u, { activity: activity.get(u.id) ?? 0, vouchWeight: weights.get(u.id) ?? 0 });
        return {
          id: u.id, name: displayName(u.name), public_id: u.public_id, status: u.status,
          is_root: u.is_root, strikes: u.strikes, can_vouch: u.can_vouch, can_add_directly: u.can_add_directly,
          vouch_count: u.vouch_count, trust_score: u.trust_score, trust_penalty: u.trust_penalty,
          displayed_trust: u.displayed_trust, risk: r.risk, risk_band: r.riskBand, human: r.human,
          trust: r.trust, parts: r.parts, adds: r.adds,
          gateway_status: r.status, flag_id: flagOf.get(u.id) ?? null, demo: u.name.startsWith("demo_"),
          bonds: bondCount.get(u.id) ?? 0,
        };
      }),
      edges: vouches.map((v) => ({
        source: v.voucher_id, target: v.vouchee_id, relation: v.relation_type,
        direct_add: v.challenge_id === null, bridge: bridgeEdge.has(`${v.voucher_id}>${v.vouchee_id}`),
        weight: (() => { const w = byId.get(v.voucher_id); return w ? Math.round(voucherWeight(w) * 100) / 100 : 0; })(),
        bond: bonds.get(pairKey(v.voucher_id, v.vouchee_id)),
      })),
      flags,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
