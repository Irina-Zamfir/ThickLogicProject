// Step 6: everything the logged-in person needs about themselves, in one call (GET /api/me).
// Trust comes from Alin's computeRisk (same numbers apps see through the gateway).
import "server-only";
import { supabaseAdmin } from "./supabase";
import { VOUCHES_REQUIRED } from "./constants";
import { displayName } from "./notifications";
import { computeRisk, type RiskBand, type TrustParts } from "./risk";
import { trustExtras } from "./activity";
import { expireStaleRequests, listIncomingRequests } from "./challenges";
import type { ChallengeStatus, JoinRequest, JoinRequestStatus, RelationType, User, UserStatus } from "./types";

type Person = { publicId: string; name: string };

/** One vouch line. relation = what the voucher is to the person vouched for. */
export type VouchLine = { person: Person; relation: RelationType; viaChallenge: boolean; since: string };

export type MyStatus = {
  me: {
    publicId: string;
    name: string;
    community: string;
    status: UserStatus;
    isRoot: boolean;
    canVouch: boolean;
    canAddDirectly: boolean;
    invitesLeft: number;
  };
  trust: { percent: number; human: boolean; riskBand: RiskBand; parts: TrustParts };
  vouches: { count: number; required: number; vouchedBy: VouchLine[]; vouchedFor: VouchLine[] };
  requests: {
    incoming: number; // waiting for my answer, as a member
    outgoing: { id: string; member: Person; relation: RelationType; status: JoinRequestStatus; expiresAt: string }[];
  };
  activeChallenge: { id: string; status: ChallengeStatus; role: "newcomer" | "member" } | null;
};

type UserRef = { public_id: string; name: string } | null;
const person = (u: UserRef): Person => ({ publicId: u?.public_id ?? "", name: displayName(u?.name) });

function fail(action: string, error: { message: string }): never {
  throw new Error(`me.${action}: ${error.message}`);
}

export async function getMyStatus(me: User): Promise<MyStatus> {
  const db = supabaseAdmin();

  const [byRes, forRes, outRes, chRes, extras, incoming] = await Promise.all([
    db.from("vouches")
      .select("relation_type, challenge_id, created_at, voucher:users!vouches_voucher_id_fkey(public_id, name)")
      .eq("vouchee_id", me.id).eq("revoked", false).order("created_at"),
    db.from("vouches")
      .select("relation_type, challenge_id, created_at, vouchee:users!vouches_vouchee_id_fkey(public_id, name)")
      .eq("voucher_id", me.id).eq("revoked", false).order("created_at"),
    db.from("join_requests")
      .select("*, member:users!join_requests_member_id_fkey(public_id, name)")
      .eq("newcomer_id", me.id).in("status", ["pending", "accepted"]).order("created_at", { ascending: false }),
    db.from("challenges")
      .select("id, status, user_a")
      .or(`user_a.eq.${me.id},user_b.eq.${me.id}`)
      .in("status", ["waiting", "running", "scoring"])
      .order("created_at", { ascending: false })
      .limit(1),
    trustExtras([me.id]),
    listIncomingRequests(me.id),
  ]);
  if (byRes.error) fail("vouchedBy", byRes.error);
  if (forRes.error) fail("vouchedFor", forRes.error);
  if (outRes.error) fail("outgoing", outRes.error);
  if (chRes.error) fail("activeChallenge", chRes.error);

  type VouchRow = { relation_type: RelationType; challenge_id: string | null; created_at: string };
  const line = (v: VouchRow, u: UserRef): VouchLine => ({
    person: person(u),
    relation: v.relation_type,
    viaChallenge: v.challenge_id !== null,
    since: v.created_at,
  });
  const vouchedBy = ((byRes.data ?? []) as unknown as (VouchRow & { voucher: UserRef })[]).map((v) => line(v, v.voucher));
  const vouchedFor = ((forRes.data ?? []) as unknown as (VouchRow & { vouchee: UserRef })[]).map((v) => line(v, v.vouchee));

  type OutRow = JoinRequest & { member: UserRef };
  const outgoing = (await expireStaleRequests((outRes.data ?? []) as unknown as OutRow[]))
    .filter((r) => r.status === "pending" || r.status === "accepted")
    .map((r) => ({ id: r.id, member: person(r.member), relation: r.relation_type, status: r.status, expiresAt: r.expires_at }));

  const ch = (chRes.data ?? [])[0] as { id: string; status: ChallengeStatus; user_a: string } | undefined;
  const risk = computeRisk(me, extras(me.id));

  return {
    me: {
      publicId: me.public_id,
      name: displayName(me.name),
      community: me.community,
      status: me.status,
      isRoot: me.is_root,
      canVouch: me.can_vouch,
      canAddDirectly: me.can_add_directly,
      invitesLeft: me.invites_left,
    },
    trust: { percent: risk.trust, human: risk.human, riskBand: risk.riskBand, parts: risk.parts },
    vouches: { count: me.vouch_count, required: VOUCHES_REQUIRED, vouchedBy, vouchedFor },
    requests: { incoming: incoming.length, outgoing },
    activeChallenge: ch ? { id: ch.id, status: ch.status, role: ch.user_a === me.id ? "newcomer" : "member" } : null,
  };
}
