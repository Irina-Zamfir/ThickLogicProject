import { requireUser } from "@/lib/auth";
import { submitAnswers } from "@/lib/challenges";
import { HttpError, json, readJson, withErrors } from "@/lib/http";
import { readUuid } from "@/lib/validate";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/challenges/:id/answers  { questionId, answers: [string, string, string] }
// Accepted only inside the question's window (+2s grace). Resubmitting overwrites.
export const POST = withErrors(async (req, ctx: Ctx) => {
  const me = await requireUser(req);
  const id = readUuid((await ctx.params).id, "Challenge");
  const body = await readJson<{ questionId?: unknown; answers?: unknown }>(req);
  if (typeof body.questionId !== "string" || !body.questionId) {
    throw new HttpError(400, "questionId is required");
  }
  if (!Array.isArray(body.answers)) throw new HttpError(400, "answers must be an array of 3 strings");
  const saved = await submitAnswers(id, me, body.questionId, body.answers);
  return json({ saved });
});
