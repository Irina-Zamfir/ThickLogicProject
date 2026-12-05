// Gemini behind the same LLM interface as FakeLLM. Server-only: the key comes from the
// server's environment and never goes to a browser, a log or an error message.

import { GoogleGenAI } from "@google/genai";
import { DEFAULT_TIMEOUT_MS, type LLM, type LLMRequest } from "./llm";

export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

type GenerateParams = {
  model: string;
  contents: string;
  config: { systemInstruction: string; responseMimeType: string; abortSignal: AbortSignal };
};
/** The one SDK call we use. Replaceable in tests, so no test ever reaches the network. */
export type GenerateFn = (params: GenerateParams) => Promise<{ text?: string | undefined }>;

type Env = Record<string, string | undefined>;

/** The key's variable name: GEMINI_API_KEY, or `api_key` as it is named today. */
export function readGeminiKey(env: Env = process.env): string | undefined {
  return env.GEMINI_API_KEY?.trim() || env.api_key?.trim() || undefined;
}

export function createGeminiLLM(opts: { apiKey?: string; model?: string; generate?: GenerateFn; env?: Env } = {}): LLM & { model: string } {
  const env = opts.env ?? process.env;
  const apiKey = opts.apiKey ?? readGeminiKey(env);
  const model = opts.model ?? env.GEMINI_MODEL?.trim() ?? DEFAULT_GEMINI_MODEL;

  let generate = opts.generate;
  if (!generate) {
    if (!apiKey) throw new Error("No Gemini key: set GEMINI_API_KEY (or api_key) in the server environment.");
    const client = new GoogleGenAI({ apiKey });
    generate = (params) => client.models.generateContent(params);
  }
  const call = generate;

  /** Never let the key leak through an error message. */
  const redact = (message: string) => (apiKey ? message.split(apiKey).join("[redacted]") : message);

  return {
    model,
    async complete(req: LLMRequest): Promise<string> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      try {
        const res = await call({
          model,
          contents: req.prompt,
          config: { systemInstruction: req.system, responseMimeType: "application/json", abortSignal: controller.signal },
        });
        const text = res.text;
        if (!text || !text.trim()) throw new Error("Gemini returned an empty reply");
        return text;
      } catch (err) {
        throw new Error(redact(`Gemini call failed: ${(err as Error)?.message ?? String(err)}`));
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
