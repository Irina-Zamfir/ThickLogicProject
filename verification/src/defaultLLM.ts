// Which AI the module uses when the caller doesn't pass one.
// Off unless the server sets VERIFICATION_LLM=gemini, so nothing calls Gemini by accident
// (tests, a teammate running the app without meaning to spend credits...).

import { createGeminiLLM } from "./gemini";
import type { LLM } from "./llm";

type Env = Record<string, string | undefined>;

export function getDefaultLLM(env: Env = process.env): LLM | null {
  if (env.VERIFICATION_LLM?.trim().toLowerCase() !== "gemini") return null;
  return createGeminiLLM({ env });
}
