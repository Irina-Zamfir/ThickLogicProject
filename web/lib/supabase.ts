// Server-only Supabase client (service-role key). Use it in API routes and server code.
// Importing this file from a client component fails the build, so the key never reaches the browser.
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

export function supabaseAdmin(): SupabaseClient {
  if (client) return client;
  // the team's .env calls the project URL SUPABASE_LINK; accept the other usual names too
  const url =
    process.env.SUPABASE_LINK ?? process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing SUPABASE_LINK or SUPABASE_SERVICE_ROLE_KEY in web/.env.local");
  }
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}
