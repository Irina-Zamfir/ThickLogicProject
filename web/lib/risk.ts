// Risk factor for the gateway (gateway-api-proposal.md, section 3). PROPOSAL: the formula and
// constants are not yet agreed by the team, so they live here instead of constants.ts.
// Pure function: no database. Input is a row of Irina's `users_with_trust` view.
import type { UserWithTrust } from "./types";

export const RISK_RANK_WEIGHT = 0.4;  // member rank contributes at most 40: only the bottom ~15%
                                      // of members read "medium" from rank alone (0.6 made ~40% medium)
export const RISK_PER_STRIKE = 15;    // each person you vouched for who was removed
export const RISK_RESTRICTED = 20;    // lost vouching rights as a penalty
export const RISK_FLAGGED_MIN = 80;   // floor while under review
export const RISK_BAND_MEDIUM_MIN = 34;
export const RISK_BAND_HIGH_MIN = 67;

export type RiskBand = "low" | "medium" | "high";
export type GatewayStatus = "member" | "under_review" | "pending" | "removed";
export type Risk = { human: boolean; status: GatewayStatus; risk: number; riskBand: RiskBand };

export function riskBand(risk: number): RiskBand {
  return risk >= RISK_BAND_HIGH_MIN ? "high" : risk >= RISK_BAND_MEDIUM_MIN ? "medium" : "low";
}

type RiskInput = Pick<UserWithTrust, "status" | "displayed_trust" | "strikes" | "can_vouch" | "is_root">;

export function computeRisk(u: RiskInput): Risk {
  if (u.status === "removed") return { human: false, status: "removed", risk: 100, riskBand: "high" };
  if (u.status === "pending") return { human: false, status: "pending", risk: 100, riskBand: "high" };

  const rank = (100 - clamp(u.displayed_trust ?? 0, 0, 100)) * RISK_RANK_WEIGHT;
  const restricted = u.status === "member" && !u.can_vouch && !u.is_root;
  let risk = rank + (u.strikes ?? 0) * RISK_PER_STRIKE + (restricted ? RISK_RESTRICTED : 0);
  if (u.status === "flagged") risk = Math.max(risk, RISK_FLAGGED_MIN);
  risk = Math.round(clamp(risk, 0, 100));

  // A flag means "re-verifying", not "AI": they stay human until they fail.
  return { human: true, status: u.status === "flagged" ? "under_review" : "member", risk, riskBand: riskBand(risk) };
}

function clamp(x: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, x));
}
