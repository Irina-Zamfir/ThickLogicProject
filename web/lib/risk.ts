// Trust and risk (gateway-api-proposal.md, section 3). PROPOSAL: not yet agreed by the team, so
// the constants live here instead of constants.ts. Pure functions: no database.
//
// TRUST (0-100) = three parts you can explain to a person:
//   network  0..50   how much trust reaches you through real people (SybilRank score minus penalties)
//   vouches  0..30   how many humans vouch for you (3 = 10, each extra +5; roots get the full 30)
//   activity -30..20 what other apps report about you (see activity.ts)
// RISK (0-100) = 100 - trust, plus evidence (strikes, lost vouching rights), with overrides:
//   pending / removed -> not human, risk 100;  under review -> still human, risk at least RISK_FLAGGED_MIN.
import { VOUCHES_REQUIRED } from "./constants";
import type { User } from "./types";

export const TRUST_NETWORK_MAX = 50;
export const TRUST_NETWORK_FULL_SCORE = 1.2;   // trust_score is scaled so a median member scores 1.0
export const TRUST_VOUCHES_AT_REQUIRED = 10;
export const TRUST_PER_EXTRA_VOUCH = 5;
export const TRUST_VOUCHES_MAX = 30;
export const TRUST_ACTIVITY_MIN = -30;
export const TRUST_ACTIVITY_MAX = 20;

export const RISK_PER_STRIKE = 10;     // each person you vouched for who was removed
export const RISK_RESTRICTED = 15;     // lost vouching rights as a penalty
export const RISK_FLAGGED_MIN = 80;    // floor while under review
export const RISK_BAND_MEDIUM_MIN = 45;
export const RISK_BAND_HIGH_MIN = 70;

export type RiskBand = "low" | "medium" | "high";
export type GatewayStatus = "member" | "under_review" | "pending" | "removed";
export type TrustParts = { network: number; vouches: number; activity: number };
/** What is added on top of 100 - trust to get risk (before the cap at 100). */
export type RiskAdds = { strikes: number; restricted: number; review: number; unverified: number };
export type Risk = {
  human: boolean; status: GatewayStatus; risk: number; riskBand: RiskBand; trust: number; parts: TrustParts;
  adds: RiskAdds;
};
export type RiskInput = Pick<User, "status" | "is_root" | "strikes" | "can_vouch" | "trust_score" | "trust_penalty" | "vouch_count">;

export function riskBand(risk: number): RiskBand {
  return risk >= RISK_BAND_HIGH_MIN ? "high" : risk >= RISK_BAND_MEDIUM_MIN ? "medium" : "low";
}

export function computeTrust(u: Omit<RiskInput, "status" | "strikes" | "can_vouch">, activity = 0): { trust: number; parts: TrustParts } {
  const effective = Math.max(0, (u.trust_score ?? 0) - (u.trust_penalty ?? 0));
  const network = TRUST_NETWORK_MAX * clamp(effective / TRUST_NETWORK_FULL_SCORE, 0, 1);
  const n = u.vouch_count ?? 0;
  const vouches = u.is_root ? TRUST_VOUCHES_MAX
    : n < VOUCHES_REQUIRED ? TRUST_VOUCHES_AT_REQUIRED * (n / VOUCHES_REQUIRED)
      : Math.min(TRUST_VOUCHES_MAX, TRUST_VOUCHES_AT_REQUIRED + TRUST_PER_EXTRA_VOUCH * (n - VOUCHES_REQUIRED));
  const act = clamp(activity, TRUST_ACTIVITY_MIN, TRUST_ACTIVITY_MAX);
  const parts = { network: Math.round(network), vouches: Math.round(vouches), activity: Math.round(act) };
  return { trust: Math.round(clamp(network + vouches + act, 0, 100)), parts };
}

export function computeRisk(u: RiskInput, activity = 0): Risk {
  const { trust, parts } = computeTrust(u, activity);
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
