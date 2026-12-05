// Trust and risk (gateway-api-proposal.md, section 3). PROPOSAL: not yet agreed by the team, so
// the constants live here instead of constants.ts. Pure functions: no database.
//
// TRUST (0-100):
//   roots    always 100: they were vetted by people we know are human
//   everyone else = three parts you can explain to a person:
//   vouches  0..50   who vouches for you: each vouch counts by the VOUCHER's own network score,
//                    so a vouch from a trusted member counts fully and one from a fake almost nothing
//   network  0..30   how much trust reaches you through real people (SybilRank score minus penalties)
//   activity -30..20 what other apps report about you (see activity.ts)
// RISK (0-100) = 100 - trust, plus evidence (strikes, lost vouching rights), with overrides:
//   pending / removed -> not human, risk 100;  under review -> still human, risk at least RISK_FLAGGED_MIN.
import type { User } from "./types";

export const TRUST_ROOT = 100;
export const TRUST_VOUCHES_MAX = 50;
export const TRUST_VOUCH_WEIGHT_FULL = 8;      // 8 full-weight vouches = all 50 points (the 5 required = 31)
export const VOUCHER_FULL_SCORE = 0.8;         // a voucher at or above this network score counts fully
export const TRUST_NETWORK_MAX = 30;
export const TRUST_NETWORK_FULL_SCORE = 1.2;   // trust_score is scaled so a median member scores 1.0
export const TRUST_ACTIVITY_MIN = -30;
export const TRUST_ACTIVITY_MAX = 20;

type Voucher = Pick<User, "is_root" | "trust_score" | "trust_penalty" | "status">;
/** How much one vouch from this person counts (0..1). Roots count fully; removed accounts count 0. */
export function voucherWeight(v: Voucher): number {
  if (v.status === "removed") return 0;
  if (v.is_root) return 1;
  return clamp(Math.max(0, (v.trust_score ?? 0) - (v.trust_penalty ?? 0)) / VOUCHER_FULL_SCORE, 0, 1);
}
/** Sum of voucher weights per vouchee, from active vouches and the users they point at. */
export function vouchWeights(
  vouches: { voucher_id: string; vouchee_id: string }[],
  usersById: Map<string, Voucher>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of vouches) {
    const voucher = usersById.get(v.voucher_id);
    if (!voucher) continue;
    out.set(v.vouchee_id, (out.get(v.vouchee_id) ?? 0) + voucherWeight(voucher));
  }
  return out;
}

export const RISK_PER_STRIKE = 10;     // each person you vouched for who was removed
export const RISK_RESTRICTED = 15;     // lost vouching rights as a penalty
export const RISK_FLAGGED_MIN = 80;    // floor while under review
export const RISK_BAND_MEDIUM_MIN = 45;
export const RISK_BAND_HIGH_MIN = 70;

export type RiskBand = "low" | "medium" | "high";
export type GatewayStatus = "member" | "under_review" | "pending" | "removed";
/** vetted: what a root gets on top of the other parts to reach 100 (0 for everyone else). */
export type TrustParts = { network: number; vouches: number; activity: number; vetted: number };
/** What is added on top of 100 - trust to get risk (before the cap at 100). */
export type RiskAdds = { strikes: number; restricted: number; review: number; unverified: number };
export type Risk = {
  human: boolean; status: GatewayStatus; risk: number; riskBand: RiskBand; trust: number; parts: TrustParts;
  adds: RiskAdds;
};
export type RiskInput = Pick<User, "status" | "is_root" | "strikes" | "can_vouch" | "trust_score" | "trust_penalty">;
/** What trust needs besides the user row: app activity and the summed weight of who vouches for them. */
export type TrustExtras = { activity?: number; vouchWeight?: number };

export function riskBand(risk: number): RiskBand {
  return risk >= RISK_BAND_HIGH_MIN ? "high" : risk >= RISK_BAND_MEDIUM_MIN ? "medium" : "low";
}

export function computeTrust(
  u: Pick<RiskInput, "is_root" | "trust_score" | "trust_penalty">,
  { activity = 0, vouchWeight = 0 }: TrustExtras = {},
): { trust: number; parts: TrustParts } {
  const effective = Math.max(0, (u.trust_score ?? 0) - (u.trust_penalty ?? 0));
  const network = TRUST_NETWORK_MAX * clamp(effective / TRUST_NETWORK_FULL_SCORE, 0, 1);
  const vouches = TRUST_VOUCHES_MAX * clamp(vouchWeight / TRUST_VOUCH_WEIGHT_FULL, 0, 1);
  const act = clamp(activity, TRUST_ACTIVITY_MIN, TRUST_ACTIVITY_MAX);
  const earned = clamp(network + vouches + act, 0, 100);
  const parts = { network: Math.round(network), vouches: Math.round(vouches), activity: Math.round(act), vetted: 0 };
  if (u.is_root) {
    parts.vetted = TRUST_ROOT - Math.round(earned);
    return { trust: TRUST_ROOT, parts };
  }
  return { trust: Math.round(earned), parts };
}

export function computeRisk(u: RiskInput, extras: TrustExtras = {}): Risk {
  const { trust, parts } = computeTrust(u, extras);
  const none = { strikes: 0, restricted: 0, review: 0, unverified: 0 };
  if (u.status === "removed" || u.status === "pending") {
    // not (or no longer) a verified human: risk 100 whatever their trust
    return { human: false, status: u.status, risk: 100, riskBand: "high", trust, parts, adds: { ...none, unverified: trust } };
  }

  const restricted = u.status === "member" && !u.can_vouch && !u.is_root;
  const adds = { ...none, strikes: (u.strikes ?? 0) * RISK_PER_STRIKE, restricted: restricted ? RISK_RESTRICTED : 0 };
  let risk = 100 - trust + adds.strikes + adds.restricted;
  if (u.status === "flagged" && risk < RISK_FLAGGED_MIN) {
    adds.review = RISK_FLAGGED_MIN - risk;
    risk = RISK_FLAGGED_MIN;
  }
  risk = Math.round(clamp(risk, 0, 100));

  // Under review stays human (Alin, 2026-12-05): how human we think someone is, is a percentage
  // (trust, which starts at 0 and grows), not a switch. A flag raises risk to at least
  // RISK_FLAGGED_MIN and the status says "under_review", so apps can still be careful.
  const flagged = u.status === "flagged";
  return {
    human: true, status: flagged ? "under_review" : "member",
    risk, riskBand: riskBand(risk), trust, parts, adds,
  };
}

function clamp(x: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, x));
}
