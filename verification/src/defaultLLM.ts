// Which AI the module uses when the caller doesn't pass one.
// Off unless the server sets VERIFICATION_LLM to "claude" or "gemini", so nothing calls
// an AI by accident (tests, a teammate running the app without meaning to spend credits...).

import { createClaudeLLM } from "./claude";
import { createGeminiLLM } from "./gemini";
import type { LLM } from "./llm";

type Env = Record<string, string | undefined>;

export function getDefaultLLM(env: Env = process.env): LLM | null {
  const choice = env.VERIFICATION_LLM?.trim().toLowerCase();
  if (choice === "claude") return createClaudeLLM({ env });
  if (choice === "gemini") return createGeminiLLM({ env });
  return null;
}
