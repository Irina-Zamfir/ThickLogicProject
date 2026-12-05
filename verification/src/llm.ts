// The one place that talks to an AI. Everything else gets an `LLM` passed in,
// so tests use FakeLLM and no real call can happen by accident.
// The real Gemini client is added in PLAN.md step C1; until then getDefaultLLM() returns null.

import type { z } from "zod";

export type LLMRequest = {
  system: string;
  prompt: string;
  timeoutMs?: number;
};

/** A text-in, text-out model. Implementations: FakeLLM (tests), Gemini (phase C). */
export interface LLM {
  complete(req: LLMRequest): Promise<string>;
}

export class LLMError extends Error {
  constructor(message: string, readonly kind: "timeout" | "invalid_reply" | "call_failed") {
    super(message);
    this.name = "LLMError";
  }
}

export const DEFAULT_TIMEOUT_MS = 15_000;

/** No real AI yet: callers fall back to the question bank / a safe "failed" score. */
export function getDefaultLLM(): LLM | null {
  return null;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LLMError(`AI did not reply within ${ms} ms`, "timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Pull the JSON out of a reply, tolerating ```json fences and text around it. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? text).trim();
  const start = body.search(/[[{]/);
  if (start < 0) throw new SyntaxError("no JSON object in reply");
  const end = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
  return JSON.parse(body.slice(start, end + 1));
}

/**
 * Ask for JSON and check it against a schema. A bad reply gets one retry with a
 * correction; a timeout or a failed call does not (falling back is faster).
 */
export async function askJSON<T>(llm: LLM, req: LLMRequest, schema: z.ZodType<T>): Promise<T> {
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let prompt = req.prompt;
  let lastProblem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    let text: string;
    try {
      text = await withTimeout(llm.complete({ ...req, prompt, timeoutMs }), timeoutMs);
    } catch (err) {
      if (err instanceof LLMError) throw err;
      throw new LLMError(`AI call failed: ${(err as Error).message}`, "call_failed");
    }
    try {
      const parsed = schema.safeParse(extractJson(text));
      if (parsed.success) return parsed.data;
      lastProblem = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "reply"}: ${i.message}`).join("; ");
    } catch (err) {
      lastProblem = `not valid JSON (${(err as Error).message})`;
    }
    prompt = `${req.prompt}\n\nYour last reply was rejected: ${lastProblem}. Reply again with JSON only, in exactly the requested format.`;
  }
  throw new LLMError(`AI reply rejected twice: ${lastProblem}`, "invalid_reply");
}

type FakeReply = string | Error | { delayMs: number; reply: string };

/** Scripted AI for tests: returns the given replies in order and records every request. */
export class FakeLLM implements LLM {
  readonly calls: LLMRequest[] = [];
  private readonly replies: FakeReply[];

  constructor(replies: FakeReply[] = []) {
    this.replies = [...replies];
  }

  async complete(req: LLMRequest): Promise<string> {
    this.calls.push(req);
    const next = this.replies.shift();
    if (next === undefined) throw new Error("FakeLLM: no scripted reply left");
    if (next instanceof Error) throw next;
    if (typeof next === "string") return next;
    await new Promise((r) => setTimeout(r, next.delayMs));
    return next.reply;
  }
}
