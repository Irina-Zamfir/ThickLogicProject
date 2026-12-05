// The large test network (~3000 accounts) behind the admin page's "Test network" switch.
// graph/large_network.py builds and scores it in memory (no database, no names); this turns that
// snapshot into the page's view with the same risk code as the live network, lays it out once,
// and caches the result next to it. Read-only: nothing here touches Supabase.
import "server-only";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { layout, type Network, type NetUser } from "@/app/admin/network/model";
import { pairKey } from "./bonds";
import { runGraphScript } from "./graph-runner";
import { computeRisk, voucherWeight, vouchWeights } from "./risk";

const GRAPH_DIR = path.resolve(process.cwd(), "..", "graph");
const SNAPSHOT = path.join(GRAPH_DIR, "large_network.json");
const VIEW = path.join(GRAPH_DIR, "large_network.view.json");

type Snapshot = {
  seed: number;
  users: { id: string; name: string; status: "member"; is_root: boolean; trust_score: number; trust_penalty: number;
           strikes: number; can_vouch: boolean; activity: number }[];
  vouches: { voucher_id: string; vouchee_id: string; relation: string }[];
  flags: { member_ids: string[]; bridge_ids: string[]; avg_trust: number }[];
  bonds?: { a: string; b: string; passed: number; failed: number; confirmed: boolean }[];
};
export type LargeNetwork = Network & { readonly: true; source: string };

let cached: LargeNetwork | null = null;

/** The large network's view, built on first use (about 5 s), then served from memory or disk. */
export async function getLargeNetwork(opts: { regenerate?: boolean } = {}): Promise<LargeNetwork> {
  if (!opts.regenerate) {
    if (cached) return cached;
    if (existsSync(VIEW)) return (cached = JSON.parse(readFileSync(VIEW, "utf-8")) as LargeNetwork);
  }
  if (opts.regenerate || !existsSync(SNAPSHOT)) await runGraphScript("large_network.py", [], 300_000);
  const snap = JSON.parse(readFileSync(SNAPSHOT, "utf-8")) as Snapshot;
  cached = buildView(snap);
  writeFileSync(VIEW, JSON.stringify(cached));
  return cached;
}

function buildView(snap: Snapshot): LargeNetwork {
  const byId = new Map(snap.users.map((u) => [u.id, u]));
  const weights = vouchWeights(snap.vouches, byId);
  const now = new Date().toISOString();
  const flags = snap.flags.map((f, i) => ({
    id: `large-flag-${i + 1}`, member_ids: f.member_ids, bridge_ids: f.bridge_ids, avg_trust: f.avg_trust,
    status: "open" as const, deadline: null, created_at: now, resolved_at: null,
  }));
  const flagOf = new Map<string, string>();
  for (const f of flags) for (const m of f.member_ids) flagOf.set(m, f.id);
  const bridgeEdge = new Set(flags.flatMap((f) => f.bridge_ids.flatMap((b) => f.member_ids.map((m) => `${b}>${m}`))));
  const incoming = new Map<string, number>();
  for (const v of snap.vouches) incoming.set(v.vouchee_id, (incoming.get(v.vouchee_id) ?? 0) + 1);
  // bond checks, computed by large_network.py with the same rules as sybilrank.py
  const bondOf = new Map((snap.bonds ?? []).map((b) => [pairKey(b.a, b.b), { passed: b.passed, failed: b.failed, confirmed: b.confirmed }]));
  const bondCount = new Map<string, number>();
  for (const b of snap.bonds ?? []) {
    if (b.confirmed) for (const id of [b.a, b.b]) bondCount.set(id, (bondCount.get(id) ?? 0) + 1);
  }

  const users: NetUser[] = snap.users.map((u) => {
    const r = computeRisk(u, { activity: u.activity, vouchWeight: weights.get(u.id) ?? 0 });
    return {
      id: u.id, name: u.name, public_id: u.id, status: u.status, is_root: u.is_root, strikes: u.strikes,
      can_vouch: u.can_vouch, can_add_directly: u.is_root, vouch_count: incoming.get(u.id) ?? 0,
      trust_score: u.trust_score, trust_penalty: u.trust_penalty, displayed_trust: 0,
      risk: r.risk, risk_band: r.riskBand, human: r.human, trust: r.trust, parts: r.parts, adds: r.adds,
      gateway_status: r.status, flag_id: flagOf.get(u.id) ?? null, demo: true, bonds: bondCount.get(u.id) ?? 0,
    };
  });
  const edges = snap.vouches.map((v) => ({
    source: v.voucher_id, target: v.vouchee_id, relation: v.relation, direct_add: false,
    bridge: bridgeEdge.has(`${v.voucher_id}>${v.vouchee_id}`),
    weight: Math.round(voucherWeight(byId.get(v.voucher_id)!) * 100) / 100,
    bond: bondOf.get(pairKey(v.voucher_id, v.vouchee_id)),
  }));

  // lay out once here, so the browser doesn't run a 3000-node simulation
  const pos = new Map<string, { x: number; y: number }>();
  layout(users, edges, pos);
  for (const u of users) {
    const p = pos.get(u.id)!;
    u.x = Math.round(p.x * 10) / 10;
    u.y = Math.round(p.y * 10) / 10;
  }
  return { generated_at: now, users, edges, flags, readonly: true, source: `large_network.py (seed ${snap.seed})` };
}
