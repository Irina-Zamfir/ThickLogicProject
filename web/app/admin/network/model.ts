// Shapes returned by GET /api/admin/network, plus the force layout.
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import type { SimulationNodeDatum } from "d3-force";

export type RiskBand = "low" | "medium" | "high";
export type NetUser = {
  id: string; name: string; public_id: string;
  status: "pending" | "member" | "flagged" | "removed";
  is_root: boolean; strikes: number; can_vouch: boolean; can_add_directly: boolean;
  vouch_count: number; trust_score: number; trust_penalty: number; displayed_trust: number;
  risk: number; risk_band: RiskBand; human: boolean;
  trust: number; parts: { network: number; vouches: number; activity: number; vetted: number };
  adds: { strikes: number; restricted: number; review: number; unverified: number };
  gateway_status: "member" | "under_review" | "pending" | "removed";
  flag_id: string | null; demo: boolean;
  x?: number; y?: number;   // precomputed position (large test network: laid out on the server)
  bonds?: number;           // confirmed bonds (relationships proven by bond checks, lib/bonds.ts)
};
/** weight: how much this vouch counts toward the vouchee's trust (0..1, the voucher's own standing).
 *  bond: this pair's bond checks in the last year, when there were any. */
export type NetEdge = {
  source: string; target: string; relation: string; direct_add: boolean; bridge: boolean; weight: number;
  bond?: { passed: number; failed: number; confirmed: boolean };
};
export type NetFlag = {
  id: string; member_ids: string[]; bridge_ids: string[]; avg_trust: number | null;
  status: "open" | "reverifying" | "confirmed_fake" | "cleared";
  deadline: string | null; created_at: string; resolved_at: string | null;
};
/** readonly: a generated test network (no database behind it), so actions are hidden. */
export type Network = { generated_at: string; users: NetUser[]; edges: NetEdge[]; flags: NetFlag[]; readonly?: boolean; source?: string };
export type Point = { x: number; y: number };

export const STATUS_LABEL: Record<NetUser["gateway_status"], string> = {
  member: "Member", under_review: "Under review", pending: "Pending", removed: "Removed",
};
export const BAND_LABEL: Record<RiskBand, string> = { low: "Low risk", medium: "Medium risk", high: "High risk" };
export const RELATION_LABEL = (r: string) => r.replace("_", " or ");

/**
 * Places nodes that don't have a position yet. Nodes that already have one stay pinned, so the
 * picture doesn't jump after an action (removing the ring leaves its spot visibly empty).
 */
export function layout(users: NetUser[], edges: NetEdge[], pos: Map<string, Point>, full = false): void {
  type N = SimulationNodeDatum & { id: string };
  const nodes: N[] = users.map((u) => {
    const p = full ? undefined : pos.get(u.id);
    return p ? { id: u.id, x: p.x, y: p.y, fx: p.x, fy: p.y } : { id: u.id };
  });
  if (nodes.every((n) => n.fx !== undefined)) return;

  const ids = new Set(users.map((u) => u.id));
  const links = edges.filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({ source: e.source, target: e.target }));
  const sim = forceSimulation(nodes)
    .force("link", forceLink<N, { source: string; target: string }>(links).id((d) => d.id).distance(26).strength(0.3))
    .force("charge", forceManyBody().strength(-42).distanceMax(320))
    .force("x", forceX(0).strength(0.045))
    .force("y", forceY(0).strength(0.045))
    .force("collide", forceCollide(6.5))
    .stop();
  for (let i = 0; i < 320; i++) sim.tick();
  for (const n of nodes) pos.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 });
}
