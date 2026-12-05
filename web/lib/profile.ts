// The public view of a user: safe to show to anyone. Frontend can import the type too.
import { VOUCHES_REQUIRED } from "./constants";
import { TRUST_ROOT } from "./risk";
import type { UserStatus, UserWithTrust } from "./types";

export type PublicProfile = {
  publicId: string;
  name: string;
  community: string;
  status: UserStatus;
  isRoot: boolean;
  trust: number;          // displayed trust, 0-100
  vouchCount: number;
  vouchesRequired: number;
};

export function toPublicProfile(u: UserWithTrust): PublicProfile {
  return {
    publicId: u.public_id,
    name: u.name,
    community: u.community,
    status: u.status,
    isRoot: u.is_root,
    trust: u.is_root ? TRUST_ROOT : u.displayed_trust, // roots were vetted by known humans (risk.ts)
    vouchCount: u.vouch_count,
    vouchesRequired: VOUCHES_REQUIRED,
  };
}