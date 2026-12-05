// Public API of the verification module (backend-contract.md, "Raisa" section).
export { generateQuestions, type GenerateDeps } from "./generateQuestions";
export { scoreChallenge, type ScoreDeps } from "./scoreChallenge";
export { fillPlaceholders, pickFromBank } from "./bank";
export { FakeLLM, type LLM } from "./llm";
export { createClaudeLLM } from "./claude";
export { createGeminiLLM } from "./gemini";
export { getDefaultLLM } from "./defaultLLM";
export * from "./constants";
export type * from "./types";
