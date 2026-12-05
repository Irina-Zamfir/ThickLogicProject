// Claude behind the same LLM interface as FakeLLM and Gemini. Server-only: the key comes
// from the server's environment and never goes to a browser, a log or an error message.

import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_TIMEOUT_MS, type LLM, type LLMRequest } from "./llm";

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
/** Claude Opus 5.5 always thinks; effort sets how much. Its default is "medium": set explicitly. */
export const DEFAULT_CLAUDE_EFFORT = "medium" as const;
type Effort = "low" | "medium" | "high" | "xhigh" | "max";

type Env = Record<string, string | undefined>;

/** ANTHROPIC_API_KEY, or `api_key` as it is named in the repo's .env today. */
export function readClaudeKey(env: Env = process.env): string | undefined {
  return env.ANTHROPIC_API_KEY?.trim() || env.api_key?.trim() || undefined;
}

type CreateParams = Parameters<Anthropic["beta"]["messages"]["create"]>[0];
type CreateResult = {
  content: Array<{ type: string; text?: string }>;
  stop_reason: string | null;
  stop_details?: { category?: string | null } | null;
};
/** The one SDK call we use. Replaceable in tests, so no test ever reaches the network. */
export type CreateFn = (params: CreateParams, opts: { signal: AbortSignal }) => Promise<CreateResult>;

export function createClaudeLLM(opts: { apiKey?: string; model?: string; effort?: Effort; create?: CreateFn; env?: Env } = {}): LLM & { model: string } {
  const env = opts.env ?? process.env;
  const apiKey = opts.apiKey ?? readClaudeKey(env);
  const model = opts.model ?? env.CLAUDE_MODEL?.trim() ?? DEFAULT_CLAUDE_MODEL;
  const effort = opts.effort ?? (env.CLAUDE_EFFORT?.trim() as Effort | undefined) ?? DEFAULT_CLAUDE_EFFORT;

  let create = opts.create;
  if (!create) {
    if (!apiKey) throw new Error("No Claude key: set ANTHROPIC_API_KEY (or api_key) in the server environment.");
    // maxRetries 1: one quick retry on overload; our own timeout still caps the total wait.
    const client = new Anthropic({ apiKey, maxRetries: 1 });
    create = (params, o) => client.beta.messages.create(params, { signal: o.signal }) as Promise<CreateResult>;
  }
  const call = create;
  const redact = (message: string) => (apiKey ? message.split(apiKey).join("[redacted]") : message);

  return {
    model,
    async complete(req: LLMRequest): Promise<string> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      try {
        const res = await call({
          model,
          max_tokens: 16000,
          system: req.system,
          messages: [{ role: "user", content: req.prompt }],
          output_config: { effort },
          // If Claude declines on safety grounds, the API reruns the request on a fallback model.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        } as CreateParams, { signal: controller.signal });

        if (res.stop_reason === "refusal") {
          throw new Error(`Claude declined the request (${res.stop_details?.category ?? "no category"})`);
        }
        if (res.stop_reason === "max_tokens") throw new Error("Claude's reply was cut off (max_tokens)");
        const text = res.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
        if (!text.trim()) throw new Error("Claude returned an empty reply");
        return text;
      } catch (err) {
        throw new Error(redact(`Claude call failed: ${(err as Error)?.message ?? String(err)}`));
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
