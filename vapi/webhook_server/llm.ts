// Provider-agnostic structured-output LLM call, shared by extraction.ts and
// escalation.ts (the two post-call Claude/Gemini touchpoints described in
// ARCHITECTURE.md and CLAUDE.md rule #5).
//
// Provider is selected via LLM_PROVIDER ("anthropic" | "gemini"), so the two
// call sites never import a provider SDK directly. Swapping providers is an
// env var change, not a code change — see DESIGN_DECISIONS.md for why this
// was built on LangChain's ChatModel interface instead of a hand-rolled
// if/else abstraction.

import { ChatAnthropic } from "@langchain/anthropic";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { z } from "zod";

export type LlmProvider = "anthropic" | "gemini";

function getProvider(): LlmProvider {
  const provider = (process.env.LLM_PROVIDER || "anthropic").toLowerCase();
  if (provider !== "anthropic" && provider !== "gemini") {
    throw new Error(
      `llm.ts: unsupported LLM_PROVIDER "${provider}" (expected "anthropic" or "gemini")`
    );
  }
  return provider;
}

function buildModel(): BaseChatModel {
  const provider = getProvider();

  if (provider === "anthropic") {
    return new ChatAnthropic({
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5",
      anthropicApiUrl: process.env.ANTHROPIC_BASE_URL || undefined,
      apiKey: process.env.ANTHROPIC_AUTH_TOKEN,
      maxTokens: 4096,
    });
  }

  return new ChatGoogleGenerativeAI({
    model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
    apiKey: process.env.GEMINI_API_KEY,
    maxOutputTokens: 4096,
  }) as unknown as BaseChatModel;
}

/**
 * Calls the configured LLM provider with a single user prompt, forcing
 * structured output that matches `schema`. This is the ONLY place either
 * provider's SDK is touched — extraction.ts / escalation.ts only ever see
 * this function and a Zod schema.
 */
export async function callStructured<T extends z.ZodTypeAny>(
  prompt: string,
  schema: T
): Promise<z.infer<T>> {
  const model = buildModel();
  const structuredModel = model.withStructuredOutput(schema);
  return structuredModel.invoke(prompt);
}
