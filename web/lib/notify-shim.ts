// TEMPORARY: stand-in for Alin's web/lib/notifications.ts (same signature, same behaviour).
// When his code is on main, delete this file and import { notify } from "./notifications".
import "server-only";
import { supabaseAdmin } from "./supabase";
import type { NotificationType } from "./types";

export async function notify(userId: string, type: NotificationType, payload: object = {}): Promise<void> {
  const { error } = await supabaseAdmin().from("notifications").insert({ user_id: userId, type, payload });
  if (error) throw error;
}
