import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage } from "@langchain/core/messages";
import { RunnableLambda } from "@langchain/core/runnables";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { CopilotClient } from "@microsoft/copilot-sdk";

const DEFAULT_TIMEOUT_MS = 180_000;

let clientPromise;

function emptyUsage() {
  return {
    requests: 0,
    premiumRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    byModel: {},
  };
}

let usageTotals = emptyUsage();

// Shared runtime authenticated as the signed-in GitHub user (github.useLoggedInUser defaults to true).
export function getCopilotClient() {
  clientPromise ??= (async () => {
    const client = new CopilotClient({ mode: "coding-agent" });
    await client.start();
    return client;
  })().catch((error) => {
    clientPromise = undefined;
    throw error;
  });
  return clientPromise;
}

export async function closeCopilotClient() {
  if (!clientPromise) return;
  const pending = clientPromise;
  clientPromise = undefined;
  const client = await pending.catch(() => undefined);
  if (!client) return;
  const errors = await client.stop();
  if (errors.length > 0) {
    throw new AggregateError(errors, "Failed to stop Copilot client cleanly");
  }
}

/** Aggregated Copilot `assistant.usage` metrics for all ChatCopilot calls in this process. */
export function getCopilotUsage() {
  return structuredClone(usageTotals);
}

export function resetCopilotUsage() {
  usageTotals = emptyUsage();
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function recordUsage(data) {
  const input = finiteNumber(data.inputTokens);
  const output = finiteNumber(data.outputTokens);
  const cost = finiteNumber(data.cost);
  usageTotals.requests += 1;
  usageTotals.premiumRequests += cost;
  usageTotals.inputTokens += input;
  usageTotals.outputTokens += output;
  usageTotals.cacheReadTokens += finiteNumber(data.cacheReadTokens);
  usageTotals.totalTokens += input + output;
  const model = (usageTotals.byModel[data.model ?? "unknown"] ??= {
    requests: 0,
    premiumRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
  });
  model.requests += 1;
  model.premiumRequests += cost;
  model.inputTokens += input;
  model.outputTokens += output;
}

function messageText(message) {
  const { content } = message;
  if (typeof content === "string") return content;
  return content
    .map((part) => (typeof part === "string" ? part : (part.text ?? "")))
    .join("");
}

export function toCopilotPrompt(messages) {
  const system = [];
  const conversation = [];
  for (const message of messages) {
    const type = message._getType();
    const text = messageText(message);
    if (type === "system") system.push(text);
    else conversation.push({ type, text });
  }
  if (conversation.length === 0) {
    throw new Error("Copilot chat model requires at least one non-system message");
  }

  const prompt =
    conversation.length === 1 && conversation[0].type === "human"
      ? conversation[0].text
      : conversation
          .map(({ type, text }) => `${type === "ai" ? "Assistant" : "User"}: ${text}`)
          .join("\n\n");
  return { system: system.join("\n\n"), prompt };
}

export function parseStructuredContent(content, schema) {
  let value;
  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new Error(`Copilot returned invalid JSON: ${content}`, { cause: error });
  }
  return typeof schema?.parse === "function" ? schema.parse(value) : value;
}

/**
 * LangChain chat model backed by the GitHub Copilot SDK. Every call runs in an
 * isolated, tool-less Copilot session that is deleted afterwards.
 */
export class ChatCopilot extends BaseChatModel {
  static lc_name() {
    return "ChatCopilot";
  }

  constructor(fields = {}) {
    super(fields);
    // Undefined lets Copilot pick its default model.
    this.model = fields.model || undefined;
    this.timeout = fields.timeout ?? DEFAULT_TIMEOUT_MS;
    this.client = fields.client;
  }

  _llmType() {
    return "copilot";
  }

  bindTools(tools) {
    if (tools.length > 0) {
      throw new Error("ChatCopilot does not support LangChain tool calling");
    }
    return this;
  }

  withStructuredOutput(schema, config = {}) {
    const runName = config.name ?? "ChatCopilotStructuredOutput";
    const llm = this.withConfig({ responseSchema: schema });
    const parse = (message) => parseStructuredContent(messageText(message), schema);
    if (!config.includeRaw) {
      return llm.pipe(RunnableLambda.from(parse)).withConfig({ runName });
    }
    return llm
      .pipe(RunnableLambda.from((raw) => ({ raw, parsed: parse(raw) })))
      .withConfig({ runName });
  }

  async _generate(messages, options) {
    const { system, prompt } = toCopilotPrompt(messages);
    const client = this.client ?? (await getCopilotClient());
    const session = await client.createSession({
      model: this.model,
      ...(system ? { systemMessage: { mode: "replace", content: system } } : {}),
      tools: { availableTools: [] },
      instructions: { skipCustomInstructions: true },
      state: {
        infiniteSessions: { enabled: false },
        enableCrossSessionStore: false,
        memory: { enabled: false },
      },
    });

    const calls = [];
    const unsubscribe = session.on("assistant.usage", (event) => {
      calls.push(event.data);
      recordUsage(event.data);
    });
    const abort = () => {
      session.abort().catch(() => {});
    };
    options.signal?.addEventListener("abort", abort, { once: true });

    let reply;
    try {
      reply = await session.sendAndWait(
        {
          prompt,
          ...(options.responseSchema ? { responseSchema: options.responseSchema } : {}),
        },
        this.timeout,
      );
    } catch (error) {
      if (error?.data?.errorType === "authentication") {
        throw new Error(
          'GitHub Copilot is not signed in. Run "npm run copilot:login" once.',
          { cause: error },
        );
      }
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", abort);
      unsubscribe();
      await session.disconnect().catch(() => {});
      await client.deleteSession(session.sessionId).catch(() => {});
    }

    const content = reply?.data?.content;
    if (typeof content !== "string" || content.length === 0) {
      throw new Error("Copilot returned no assistant message");
    }

    const sum = (key) => calls.reduce((total, call) => total + finiteNumber(call[key]), 0);
    const inputTokens = sum("inputTokens");
    const outputTokens = sum("outputTokens");
    const message = new AIMessage({
      content,
      usage_metadata: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
      },
      response_metadata: {
        model_provider: "copilot",
        model_name: calls.at(-1)?.model ?? this.model,
        premium_requests: sum("cost"),
      },
    });
    return { generations: [{ text: content, message }] };
  }
}

/**
 * Prebuilt LangGraph ReAct agent that answers with JSON matching `schema` in a
 * single Copilot request; the parsed value is returned as `structuredResponse`.
 */
export function createCopilotStructuredAgent({ schema, prompt, model, client, name }) {
  const llm = new ChatCopilot({ model, client }).withConfig({ responseSchema: schema });
  return createReactAgent({
    llm,
    tools: [],
    prompt,
    name,
    postModelHook: (state) => ({
      structuredResponse: parseStructuredContent(
        messageText(state.messages.at(-1)),
        schema,
      ),
    }),
  });
}
