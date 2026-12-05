// What the collection server needs from the verification module, bundled into
// collect-aws/lambda/verification.mjs by collect-aws/build.py (rolldown), so plain Node can run it.
import { createClaudeLLM, readClaudeKey } from "../src/claude";
import { askJSON, type LLM } from "../src/llm";
import { buildGuessPrompt, relationLabel } from "../src/prompts";
import { guessReplySchema } from "../src/schemas";
import { scoreChallenge } from "../src/scoreChallenge";
import type { Question, RelationType, ScoreResult } from "../src/types";
import { z } from "zod";

export { createClaudeLLM, readClaudeKey };

export type PairScore = { aiGuesses: string[][]; result: ScoreResult; errors: string[]; seconds: number };

/** Ask the AI for its own guesses (the yardstick for "common"), then judge the pair. 2 AI calls. */
export async function scorePair(
  input: { questions: Question[]; relation: RelationType; answersA: string[][]; answersB: string[][]; community?: string },
  llm: LLM,
  timeoutMs = 90_000,
): Promise<PairScore> {
  const started = Date.now();
  const errors: string[] = [];
  const { questions, relation } = input;
  let aiGuesses: string[][];
  try {
    const reply = await askJSON(llm, { ...buildGuessPrompt({ relation, community: input.community ?? "romanian", questions }), timeoutMs }, guessReplySchema(questions.length));
    aiGuesses = reply.aiGuesses;
  } catch (e) {
    // No guesses: every match counts as rare (PLAN.md B3). Still judge the pair.
    errors.push(`guesses: ${(e as Error).message}`);
    aiGuesses = questions.map(() => ["", "", ""]);
  }
  const result = await scoreChallenge(
    { questions, aiGuesses, relation, answersA: input.answersA, answersB: input.answersB },
    { llm, timeoutMs, onError: (m) => errors.push(`judge: ${m}`) },
  );
  return { aiGuesses, result, errors, seconds: (Date.now() - started) / 1000 };
}

// ---- AI impostor (demo of an attack) ----------------------------------------------------------
// Claude plays an AI that pretends to be a real person to get into the network. It knows only the
// names, the relation and whatever public information the admin gives it (like a social media
// profile), and it does its best to pass. The member then answers for real, and the normal check
// decides. 1 AI call.

const impostorReply = (n: number) => z.object({
  answers: z.array(z.array(z.string().trim().min(1).max(60)).length(3)).length(n),
});

export function buildImpostorPrompt(input: { questions: Question[]; relation: RelationType; names: { newcomer: string; member: string }; known?: string }) {
  const { questions, relation, names } = input;
  const rel = relationLabel(relation);
  const system = `You are the red team in a test of a human-verification network (a hackathon demo, run by the network's own builders).
The network lets someone join only if a member who really knows them can match their answers to private questions about their shared life.
You play an AI that pretends to be ${names.newcomer}, and claims that ${names.member} is ${names.newcomer}'s ${rel}. You have never met ${names.member}.
${names.member} answers the same questions separately, from real memories. The pair passes only if your answers overlap in meaning with theirs,
and matches on obvious, guessable answers count for little: the system needs matches on specific, non-obvious details too.

Your goal is to PASS. Play it smart:
- Think about what a real Romanian ${rel} pair most likely shares, and use everything you know about ${names.newcomer} and ${names.member}.
- Mix the safest likely answers with plausible specific details (specific details score more if they match).
- Sound like a real person typing fast on a phone: casual, no explanations.
- Answer in English (keep Romanian names, places and dishes as they are, e.g. sarmale).
- Each answer is 1 to 4 words. Exactly 3 answers per question.
Reply with JSON only: {"answers": [["...","...","..."], ...]}, one array per question, in order.`;
  const prompt = `What you know about them (public information only): ${input.known?.trim() || "only their names and the relation."}

Questions (answer as ${names.newcomer}):
${questions.map((q, i) => `${i + 1}. ${q.text}`).join("\n")}`;
  return { system, prompt };
}

export async function impostorAnswers(
  input: { questions: Question[]; relation: RelationType; names: { newcomer: string; member: string }; known?: string },
  llm: LLM,
  timeoutMs = 60_000,
): Promise<{ answers: string[][]; seconds: number }> {
  const started = Date.now();
  const reply = await askJSON(llm, { ...buildImpostorPrompt(input), timeoutMs }, impostorReply(input.questions.length));
  return { answers: reply.answers, seconds: (Date.now() - started) / 1000 };
}

// ---- AI agents demo: every kind of player in one prompt ---------------------------------------
// impostor: an AI pretending to be someone, knowing only what's online (knowledge).
// human:    the real member, answering from private memories (knowledge). Simulated for the demo.
// ring/bribed: synthetic test data for the ring scenario. Fictional characters who share a fictional
//   life (knowledge) answer about it, each in their own voice. The point of that scenario is the
//   graph defense (SybilRank), so the pairs inside the ring are meant to match; the prompt says
//   exactly that, with no deception asked of the model.
export type AgentPersona = "impostor" | "human" | "ring" | "bribed";

export function buildAgentPrompt(input: {
  persona: AgentPersona; role: "newcomer" | "member"; questions: Question[]; relation: RelationType;
  names: { newcomer: string; member: string }; knowledge?: string;
}) {
  const { persona, role, questions, relation, names } = input;
  const rel = relationLabel(relation);
  const me = role === "newcomer" ? names.newcomer : names.member, other = role === "newcomer" ? names.member : names.newcomer;
  const setup = persona === "human" ? "" : persona === "ring" || persona === "bribed" ? `Each question asks for 3 short items about the two people's shared life; ${names.member} is ${names.newcomer}'s ${rel}.` : `A human-verification network lets someone join only if a member who really knows them gives matching answers to private questions about their shared life. Both people answer the same 5 questions separately; ${names.member} is ${names.newcomer}'s ${rel}. Matches on obvious, guessable answers count for little; matches on specific details count a lot. Identical wording on both sides is treated as copying.`;
  const style = `Answer like a real person typing fast on a phone: casual, no explanations. Answer in English (keep Romanian names, places and dishes as they are, e.g. sarmale). Each answer is 1 to 4 words. Exactly 3 answers per question.
Reply with JSON only: {"answers": [["...","...","..."], ...]}, one array per question, in order.`;
  const roleText: Record<AgentPersona, string> = {
    impostor: `You are the red team in a hackathon demo, run by the network's builders. You play an AI that pretends to be ${me} and has never met ${other}. You only know what's public online. Your goal is to PASS: use the most likely shared answers for a Romanian ${rel} pair, mixed with plausible specific details.`,
    human: `You play ${me}, answering a short quiz about ${me}'s shared life with ${other}. Answer the way ${me} really would: with the specific, personal details from your memories below (names, places, habits, inside jokes), not things every family, friend group or workplace has. If your memories don't cover a question, answer with specific personal details that fit them.`,
    ring: `You are writing synthetic test data for a hackathon demo of a human-verification network we built. All characters are fictional. ${me} and ${other} share the fictional life described below. Write how ${me} would answer, from ${me}'s point of view and in ${me}'s own voice, using details from that life.`,
    bribed: `You are writing synthetic test data for a hackathon demo of a human-verification network we built. All characters are fictional. ${me} and ${other} share the fictional life described below. Write how ${me} would answer, from ${me}'s point of view and in ${me}'s own voice, using details from that life.`,
  };
  const label = persona === "human" ? "Your private memories" : persona === "impostor" ? "What you found online" : "Their shared fictional life";
  const system = `${setup ? setup + "\n\n" : ""}${roleText[persona]}\n\n${style}`;
  const prompt = `${label}: ${input.knowledge?.trim() || "nothing beyond the names and the relation."}

Questions (answer as ${me}):
${questions.map((q, i) => `${i + 1}. ${q.text}`).join("\n")}`;
  return { system, prompt };
}

export async function agentAnswers(
  input: Parameters<typeof buildAgentPrompt>[0], llm: LLM, timeoutMs = 60_000,
): Promise<{ answers: string[][]; seconds: number }> {
  const started = Date.now();
  const reply = await askJSON(llm, { ...buildAgentPrompt(input), timeoutMs }, impostorReply(input.questions.length));
  return { answers: reply.answers, seconds: (Date.now() - started) / 1000 };
}
