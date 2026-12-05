// The gateway (gateway-api-proposal.md): how other apps learn "is this a human, and how risky?".
//
// MOCK VERSION, no schema change: the proposal's `apps` / `app_grants` tables don't exist yet, so
//  - apps are registered in code (one demo app, VideoApp),
//  - codes and access tokens are sealed with AES-256-GCM (opaque to apps, no token table),
//  - each app's id for a user ("sub") is an HMAC of (app, user), so apps can't compare notes.
// When the tables land, grants and revocation move to the database; the HTTP API stays the same.
import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "./supabase";
import { computeRisk, type GatewayStatus, type RiskBand } from "./risk";
import { activitySums } from "./activity";
import { displayName } from "./notifications";
import type { UserWithTrust } from "./types";

export const CODE_TTL_SECONDS = 60;
export const TOKEN_TTL_SECONDS = 3600;
export const SCOPES = ["human", "name"] as const;
export type Scope = typeof SCOPES[number];

export type GatewayApp = { id: string; name: string; description: string; redirectUris: string[] };

export function getApp(appId: string | null): GatewayApp | null {
  if (appId === "videoapp") {
    return {
      id: "videoapp",
      name: "VideoApp",
      description: "A video site that only lets humans watch, comment and upload.",
      redirectUris: [process.env.VIDEOAPP_REDIRECT_URI ?? "http://localhost:3000/demo/videoapp/callback"],
    };
  }
  return null;
}

function appSecret(appId: string): string | undefined {
  return appId === "videoapp" ? process.env.VIDEOAPP_CLIENT_SECRET : undefined;
}

export function checkAppSecret(appId: string, given: string): boolean {
  const expected = appSecret(appId);
  if (!expected) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Exact match only: a code must never be sent to a URL the app didn't register. */
export function redirectAllowed(app: GatewayApp, redirectUri: string | null): redirectUri is string {
  return !!redirectUri && app.redirectUris.includes(redirectUri);
}

export function parseScopes(raw: unknown): Scope[] {
  const list = typeof raw === "string" ? raw.split(/[ ,]+/) : Array.isArray(raw) ? raw : [];
  const set = new Set<Scope>(["human"]);
  for (const s of list) if ((SCOPES as readonly string[]).includes(s)) set.add(s as Scope);
  return [...set];
}

// --- sealed tokens ----------------------------------------------------------------------------
function secret(): string {
  const s = process.env.GATEWAY_SECRET;
  if (!s) throw new Error("GATEWAY_SECRET is not set in web/.env.local");
  return s;
}
const key = () => createHash("sha256").update(`seal:${secret()}`).digest();

type Sealed = { typ: "code" | "access"; uid: string; app: string; scope: Scope[]; ru?: string; exp: number };

function seal(payload: Sealed): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

function unseal(token: string, typ: Sealed["typ"]): Sealed | null {
  try {
    const raw = Buffer.from(token, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const json = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    const p = JSON.parse(json) as Sealed;
    if (p.typ !== typ || p.exp < Date.now() / 1000) return null;
    return p;
  } catch {
    return null; // tampered, wrong key or garbage
  }
}

export function pairwiseSub(userId: string, appId: string): string {
  return createHmac("sha256", secret()).update(`sub:${appId}:${userId}`).digest("base64url").slice(0, 22);
}

const now = () => Math.floor(Date.now() / 1000);

export function issueCode(userId: string, app: GatewayApp, redirectUri: string, scope: Scope[]): string {
  return seal({ typ: "code", uid: userId, app: app.id, scope, ru: redirectUri, exp: now() + CODE_TTL_SECONDS });
}

/** Code -> access token. Accepted for the hackathon: a code can be replayed within its 60 seconds. */
export function exchangeCode(code: string, appId: string, redirectUri?: string): { token: string; sub: string } | null {
  const c = unseal(code, "code");
  if (!c || c.app !== appId) return null;
  if (redirectUri && c.ru !== redirectUri) return null;
  const token = seal({ typ: "access", uid: c.uid, app: c.app, scope: c.scope, exp: now() + TOKEN_TTL_SECONDS });
  return { token, sub: pairwiseSub(c.uid, c.app) };
}

export function readAccessToken(header: string | null): Sealed | null {
  const m = header?.match(/^Bearer\s+(.+)$/i);
  return m ? unseal(m[1].trim(), "access") : null;
}

// --- what apps get ------------------------------------------------------------------------------
export type GatewayProfile = {
  sub: string;
  human: boolean;
  status: GatewayStatus;
  risk: number;
  risk_band: RiskBand;
  name?: string;
  checked_at: string;
};

/** Read fresh on every call, so a flag or removal reaches every app at once. Never the evidence. */
export async function profileFor(userId: string, appId: string, scope: Scope[]): Promise<GatewayProfile | null> {
  const { data, error } = await supabaseAdmin().from("users_with_trust").select("*").eq("id", userId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const u = data as UserWithTrust;
  const r = computeRisk(u, (await activitySums([u.id])).get(u.id) ?? 0);
  return {
    sub: pairwiseSub(u.id, appId),
    human: r.human,
    status: r.status,
    risk: r.risk,
    risk_band: r.riskBand,
    ...(scope.includes("name") ? { name: displayName(u.name).split(" ")[0] } : {}),
    checked_at: new Date().toISOString(),
  };
}
