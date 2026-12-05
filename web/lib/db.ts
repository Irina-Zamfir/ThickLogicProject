// Database helpers shared by the whole team (see backend-contract.md).
// Server-only: uses the service-role client.
import "server-only";
import { supabaseAdmin } from "./supabase";
import { VOUCHES_REQUIRED, COMMUNITY_DEFAULT } from "./constants";
import type { User, Vouch, UserWithTrust } from "./types";
import { randomInt } from "crypto";
import { HttpError } from "./http";
import type { RelationType } from "./constants";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(action: string, error: { message: string }): never {
  throw new Error(`db.${action}: ${error.message}`);
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export async function getUser(id: string): Promise<User | null> {
  if (!UUID_RE.test(id)) return null; // avoid a Postgres error on bad input
  const { data, error } = await supabaseAdmin()
    .from("users")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) fail("getUser", error);
  return data as User | null;
}

export async function getUserByPublicId(publicId: string): Promise<User | null> {
  const { data, error } = await supabaseAdmin()
    .from("users")
    .select("*")
    .eq("public_id", publicId.trim().toUpperCase())
    .maybeSingle();
  if (error) fail("getUserByPublicId", error);
  return data as User | null;
}

export async function updateUser(id: string, patch: Partial<User>): Promise<User> {
  const clean: Partial<User> = { ...patch };
  delete clean.id;          // never change the primary key
  delete clean.created_at;
  const { data, error } = await supabaseAdmin()
    .from("users")
    .update(clean)
    .eq("id", id)
    .select()
    .single();
  if (error) fail("updateUser", error);
  return data as User;
}

/** The users row linked to a Supabase Auth account (set on login). */
export async function getUserByAuthId(authUserId: string): Promise<User | null> {
  const { data, error } = await supabaseAdmin()
    .from("users")
    .select("*")
    .eq("auth_user_id", authUserId)
    .maybeSingle();
  if (error) fail("getUserByAuthId", error);
  return data as User | null;
}

/** A user plus displayed trust (0-100%), from the users_with_trust view. */
export async function getUserWithTrust(
  filter: { id: string } | { publicId: string }
): Promise<UserWithTrust | null> {
  let query = supabaseAdmin().from("users_with_trust").select("*");
  if ("id" in filter) {
    if (!UUID_RE.test(filter.id)) return null;
    query = query.eq("id", filter.id);
  } else {
    query = query.eq("public_id", filter.publicId.trim().toUpperCase());
  }
  const { data, error } = await query.maybeSingle();
  if (error) fail("getUserWithTrust", error);
  return data as UserWithTrust | null;
}

// ---------------------------------------------------------------------------
// Public IDs: first 3 letters of the name + 4 random digits, e.g. ANA-4821
// ---------------------------------------------------------------------------

const PUBLIC_ID_ATTEMPTS = 10;

/** "Ștefan Pop" -> "STE-0427". Pads short names with X ("Io" -> "IOX-..."). */
export function makePublicId(name: string): string {
  const letters = name
    .normalize("NFD")                 // "Ș" -> "S" + combining mark
    .replace(/[\u0300-\u036f]/g, "")  // drop the marks (ă â î ș ț)
    .toUpperCase()
    .replace(/[^A-Z]/g, "");          // keep only A-Z
  const prefix = (letters + "XXX").slice(0, 3);
  const digits = String(randomInt(0, 10_000)).padStart(4, "0");
  return `${prefix}-${digits}`;
}

/**
 * Create a user with a unique public_id, retrying on collision.
 * Defaults match the contract: pending, trust 0, can_vouch false.
 */
export async function createUser(input: {
  name: string;
  community?: string;
  status?: User["status"];
  canVouch?: boolean;
  authUserId?: string | null;
}): Promise<User> {
  const name = input.name.trim();
  if (!name) throw new Error("db.createUser: name is required");

  for (let attempt = 0; attempt < PUBLIC_ID_ATTEMPTS; attempt++) {
    const { data, error } = await supabaseAdmin()
      .from("users")
      .insert({
        public_id: makePublicId(name),
        name,
        community: input.community?.trim() || COMMUNITY_DEFAULT,
        status: input.status ?? "pending",
        can_vouch: input.canVouch ?? false,
        auth_user_id: input.authUserId ?? null,
      })
      .select()
      .single();

    if (!error) return data as User;
    // 23505 = unique violation; retry only if it was the public_id that collided
    const publicIdTaken = error.code === "23505" && error.message.includes("public_id");
    if (!publicIdTaken) fail("createUser", error);
  }
  throw new Error(`db.createUser: no free public_id for "${name}" after ${PUBLIC_ID_ATTEMPTS} tries`);
}

/**
 * Root adds a person directly (no challenge). One transaction in Postgres:
 * new member + vouch + relation + root's invites_left - 1. Retries on public_id collision.
 */
export async function rootAddMember(input: {
  rootId: string;
  name: string;
  relation: RelationType;   // what the root is to the new person
  community: string;
}): Promise<User> {
  const name = input.name.trim();
  for (let attempt = 0; attempt < PUBLIC_ID_ATTEMPTS; attempt++) {
    const { data, error } = await supabaseAdmin().rpc("root_add_member", {
      p_root_id: input.rootId,
      p_public_id: makePublicId(name),
      p_name: name,
      p_community: input.community,
      p_relation: input.relation,
    });
    if (!error) return data as User;

    if (error.message.includes("NOT_ALLOWED_TO_ADD")) {
      throw new HttpError(403, "Only roots with direct-add rights can add people directly");
    }
    if (error.message.includes("NO_INVITES_LEFT")) {
      throw new HttpError(403, "No invites left");
    }
    const publicIdTaken = error.code === "23505" && error.message.includes("public_id");
    if (!publicIdTaken) fail("rootAddMember", error);
  }
  throw new Error(`db.rootAddMember: no free public_id for "${name}" after ${PUBLIC_ID_ATTEMPTS} tries`);
}

// ---------------------------------------------------------------------------
// Vouches
// ---------------------------------------------------------------------------

/** Active vouches TO this user (who vouched for me). */
export async function getVouchers(userId: string): Promise<Vouch[]> {
  const { data, error } = await supabaseAdmin()
    .from("vouches")
    .select("*")
    .eq("vouchee_id", userId)
    .eq("revoked", false)
    .order("created_at");
  if (error) fail("getVouchers", error);
  return (data ?? []) as Vouch[];
}

/** Active vouches FROM this user (who I vouched for). */
export async function getVouchees(userId: string): Promise<Vouch[]> {
  const { data, error } = await supabaseAdmin()
    .from("vouches")
    .select("*")
    .eq("voucher_id", userId)
    .eq("revoked", false)
    .order("created_at");
  if (error) fail("getVouchees", error);
  return (data ?? []) as Vouch[];
}

/**
 * Revoke active vouches matching the filter (at least one id is required,
 * so this can never revoke the whole table). Recounts every affected vouchee.
 */
export async function revokeVouches(
  filter: { voucherId?: string; voucheeId?: string },
  reason: string
): Promise<Vouch[]> {
  if (!filter.voucherId && !filter.voucheeId) {
    throw new Error("db.revokeVouches: give voucherId and/or voucheeId");
  }
  let query = supabaseAdmin()
    .from("vouches")
    .update({ revoked: true, revoked_reason: reason })
    .eq("revoked", false);
  if (filter.voucherId) query = query.eq("voucher_id", filter.voucherId);
  if (filter.voucheeId) query = query.eq("vouchee_id", filter.voucheeId);

  const { data, error } = await query.select();
  if (error) fail("revokeVouches", error);
  const revoked = (data ?? []) as Vouch[];

  const affected = [...new Set(revoked.map((v) => v.vouchee_id))];
  for (const voucheeId of affected) await recountVouches(voucheeId);

  return revoked;
}

/**
 * Recompute vouch_count from active vouches and save it.
 * A non-root member who drops below VOUCHES_REQUIRED goes back to pending
 * and loses vouching rights. Not demoted: roots (no vouches) and people a root
 * added directly, while that direct vouch (challenge_id = null) is still active.
 */
export async function recountVouches(userId: string): Promise<number> {
  const { data, error } = await supabaseAdmin()
    .from("vouches")
    .select("challenge_id")
    .eq("vouchee_id", userId)
    .eq("revoked", false);
  if (error) fail("recountVouches", error);
  const active = (data ?? []) as { challenge_id: string | null }[];
  const vouchCount = active.length;
  const addedDirectly = active.some((v) => v.challenge_id === null);

  const user = await getUser(userId);
  if (!user) throw new Error(`db.recountVouches: user ${userId} not found`);

  const patch: Partial<User> = { vouch_count: vouchCount };
  const exempt = user.is_root || addedDirectly;
  if (user.status === "member" && !exempt && vouchCount < VOUCHES_REQUIRED) {
    patch.status = "pending";
    patch.can_vouch = false;
  }
  await updateUser(userId, patch);
  return vouchCount;
}