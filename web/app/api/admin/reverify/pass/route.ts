// POST /api/admin/reverify/pass  { userId }  DEMO/TEST ONLY.
// Pretends a re-verify challenge for this flagged user just passed, by calling the same
// handleChallengeFinished() that Irina's challenge flow calls. Lets us show the honest village
// case before the real re-verify challenge is wired up.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { handleChallengeFinished } from "@/lib/defense";

export async function POST(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const { userId } = await req.json();
    if (typeof userId !== "string") return Response.json({ error: "userId required" }, { status: 400 });
    await handleChallengeFinished({ kind: "reverify", status: "passed", user_a: userId });
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
