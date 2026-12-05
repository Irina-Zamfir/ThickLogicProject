// Input validation shared by API routes. Each reader returns a clean value or throws a 400.
import "server-only";
import { RELATION_TYPES, type RelationType } from "./constants";
import { HttpError } from "./http";

export const MAX_NAME = 60;
export const MAX_COMMUNITY = 40;

export function isRelationType(value: unknown): value is RelationType {
  return typeof value === "string" && (RELATION_TYPES as readonly string[]).includes(value);
}

export function readName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new HttpError(400, "name is required");
  if (name.length > MAX_NAME) throw new HttpError(400, `name must be at most ${MAX_NAME} characters`);
  return name;
}

/** Optional: undefined if not given. */
export function readCommunity(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "community must be a non-empty string");
  }
  const community = value.trim().toLowerCase();
  if (community.length > MAX_COMMUNITY) {
    throw new HttpError(400, `community must be at most ${MAX_COMMUNITY} characters`);
  }
  return community;
}

export function readRelation(value: unknown): RelationType {
  if (!isRelationType(value)) {
    throw new HttpError(400, `relation must be one of: ${RELATION_TYPES.join(", ")}`);
  }
  return value;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** For ids that come from the URL: 404 instead of a Postgres error. */
export function readUuid(value: string, what = "Item"): string {
  if (!UUID_RE.test(value)) throw new HttpError(404, `${what} not found`);
  return value;
}
