// Row types for every table. Mirrors supabase/migrations and backend-contract.md.
import type { RelationType } from "./constants";

export type { RelationType };
export type UserStatus = "pending" | "member" | "flagged" | "removed";
export type RequestKind = "join" | "reverify";
export type JoinRequestStatus = "pending" | "accepted" | "declined" | "expired" | "completed";
export type ChallengeStatus = "waiting" | "running" | "scoring" | "passed" | "failed" | "suspicious";
export type FlagStatus = "open" | "reverifying" | "confirmed_fake" | "cleared";

export type User = {
  id: string;
  public_id: string;            // e.g. ANA-4821
  auth_user_id: string | null;  // Supabase Auth user, linked on login
  name: string;
  community: string;
  is_root: boolean;
  status: UserStatus;
  trust_score: number;          // raw SybilRank (Alin)
  trust_penalty: number;
  strikes: number;
  can_vouch: boolean;
  can_add_directly: boolean;
  invites_left: number;
  vouch_count: number;
  created_at: string;
};

/** Row of the `users_with_trust` view. */
export type UserWithTrust = User & {
  effective_trust: number;      // max(0, trust_score - trust_penalty)
  displayed_trust: number;      // 0-100, percentile among members
};

export type Relation = {
  id: string;
  user_id: string;              // the newcomer
  other_user_id: string;        // the voucher
  relation_type: RelationType;  // what other_user is to user
  created_at: string;
};

export type JoinRequest = {
  id: string;
  kind: RequestKind;
  newcomer_id: string;
  member_id: string;
  relation_type: RelationType;
  status: JoinRequestStatus;
  created_at: string;
  expires_at: string;
};

// --- verification types (owned by Raisa, see backend-contract.md) ---
export type Level = "culture" | "history" | "recent" | "perspective";
export type Question = { id: string; text: string; level: Level };
export type Match = { a: string; b: string; rarity: "common" | "rare"; weight: number };
export type QuestionResult = {
  questionId: string;
  matches: Match[];
  overlap: number;
  verdict: "fail" | "human" | "suspicious";
};
export type ScoreResult = {
  results: QuestionResult[];
  score: number;
  outcome: "passed" | "failed" | "suspicious";
  reasons: string[];
};

export type Challenge = {
  id: string;
  join_request_id: string | null;
  kind: RequestKind;
  user_a: string;               // newcomer
  user_b: string;               // member
  relation_type: RelationType;
  questions: Question[];
  ai_guesses: string[][];       // [5][3], never send to clients
  status: ChallengeStatus;
  user_a_ready_at: string | null;
  user_b_ready_at: string | null;
  started_at: string | null;
  score: number | null;
  result: ScoreResult | null;
  created_at: string;
};

export type Answer = {
  id: string;
  challenge_id: string;
  user_id: string;
  question_id: string;
  answers: [string, string, string];
  submitted_at: string;
};

export type Vouch = {
  id: string;
  voucher_id: string;
  vouchee_id: string;
  challenge_id: string | null;  // null = root direct add
  relation_type: RelationType;
  created_at: string;
  revoked: boolean;
  revoked_reason: string | null;
};

export type Flag = {
  id: string;
  member_ids: string[];
  bridge_ids: string[];
  avg_trust: number | null;
  status: FlagStatus;
  deadline: string | null;
  created_at: string;
  resolved_at: string | null;
};

export type NotificationType =
  | "verification_request" | "request_declined" | "request_expired"
  | "challenge_ready" | "challenge_result" | "vouch_confirmed" | "became_member"
  | "reverification_required" | "reverification_passed" | "account_removed"
  | "vouchee_removed" | "vouching_restricted" | "direct_add_revoked" | "vouch_revoked";

export type Notification = {
  id: string;
  user_id: string;
  type: NotificationType;
  payload: Record<string, unknown>;
  read: boolean;
  created_at: string;
};

export type TrustEvent = {
  id: string;
  user_id: string;
  delta: number;
  reason: string;
  created_at: string;
};
