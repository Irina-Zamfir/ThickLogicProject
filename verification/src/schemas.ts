// The exact JSON shapes the AI must reply with. Anything else is rejected (and retried once).

import { z } from "zod";
import {
  ANSWER_SLOTS, ANSWER_TYPES, LEVEL_MIX, LEVELS, MAX_QUESTION_LENGTH, QUESTIONS_PER_CHALLENGE,
  type ChallengeKind,
} from "./constants";
import { PLACEHOLDERS } from "./bank";

const guessList = z.array(z.string().trim().min(1).max(80)).length(ANSWER_SLOTS);

const generatedQuestion = z.object({
  text: z.string().trim().min(10).max(MAX_QUESTION_LENGTH)
    .refine((t) => /\b3\b/.test(t), "must ask for 3 items")
    .refine(
      (t) => (t.match(/\[[A-Z_]+\]/g) ?? []).every((p) => (PLACEHOLDERS as readonly string[]).includes(p)),
      "only [NEWCOMER] and [MEMBER] placeholders are allowed",
    ),
  level: z.enum(LEVELS),
  answerType: z.enum(ANSWER_TYPES),
});

/** Reply to buildGeneratePrompt: 5 questions in the right level mix, 3 guesses each. */
export function generateReplySchema(kind: ChallengeKind) {
  return z.object({
    questions: z.array(generatedQuestion).length(QUESTIONS_PER_CHALLENGE),
    aiGuesses: z.array(guessList).length(QUESTIONS_PER_CHALLENGE),
  }).superRefine((reply, ctx) => {
    for (const level of LEVELS) {
      const got = reply.questions.filter((q) => q.level === level).length;
      const want = LEVEL_MIX[kind][level];
      if (got !== want) {
        ctx.addIssue({ code: "custom", path: ["questions"], message: `expected ${want} ${level} question(s), got ${got}` });
      }
    }
    const texts = reply.questions.map((q) => q.text.toLowerCase());
    if (new Set(texts).size !== texts.length) {
      ctx.addIssue({ code: "custom", path: ["questions"], message: "questions must all be different" });
    }
  });
}
export type GenerateReply = z.infer<ReturnType<typeof generateReplySchema>>;

/** Reply to buildGuessPrompt: 3 guesses for each of n questions. */
export function guessReplySchema(n: number) {
  return z.object({ aiGuesses: z.array(guessList).length(n) });
}

/** Reply to buildJudgePrompt: the pairs found for each question. */
export const judgeReplySchema = z.object({
  questions: z.array(z.object({
    questionId: z.string(),
    pairs: z.array(z.object({
      a: z.string(),
      b: z.string(),
      matchesAiGuess: z.boolean(),
    })).max(ANSWER_SLOTS),
  })),
});
export type JudgeReply = z.infer<typeof judgeReplySchema>;
