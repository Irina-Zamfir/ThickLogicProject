// POST /api/admin/demo/reset: wipe the demo_ accounts and seed a fresh demo network.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { runGraphScript } from "@/lib/graph-runner";

export async function POST(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const out = await runGraphScript("seed_demo_network.py");
    return Response.json({ ok: true, log: out.stdout.trim() });
  } catch (e) {
    return errorResponse(e);
  }
}
