import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  ChatCopilot,
  createCopilotStructuredAgent,
  getCopilotUsage,
  resetCopilotUsage,
} from "../src/llm/chatCopilot.js";

function createFakeClient(content) {
  const calls = { sessions: [], sends: [], deleted: [] };
  const client = {
    async createSession(options) {
      const sessionId = `session-${calls.sessions.length}`;
      calls.sessions.push(options);
      const listeners = [];
      return {
        sessionId,
        on(type, listener) {
          listeners.push({ type, listener });
          return () => {};
        },
        async sendAndWait(message) {
          calls.sends.push(message);
          for (const { type, listener } of listeners) {
            if (type === "assistant.usage") {
              listener({
                data: { model: "fake-model", inputTokens: 10, outputTokens: 4, cost: 1 },
              });
            }
          }
          return { data: { content } };
        },
        async abort() {},
        async disconnect() {},
      };
    },
    async deleteSession(sessionId) {
      calls.deleted.push(sessionId);
    },
  };
  return { client, calls };
}

test("structured agent answers with one isolated Copilot request", async () => {
  resetCopilotUsage();
  const schema = z.object({ keywords: z.array(z.string()) });
  const { client, calls } = createFakeClient('{"keywords":["country","package"]}');
  const agent = createCopilotStructuredAgent({ schema, prompt: "Extract keywords.", client });

  const result = await agent.invoke({
    messages: [{ role: "user", content: "Question: where is my package?" }],
  });

  assert.deepEqual(result.structuredResponse, { keywords: ["country", "package"] });
  assert.equal(calls.sends.length, 1);
  assert.equal(calls.sends[0].prompt, "Question: where is my package?");
  assert.equal(calls.sends[0].responseSchema, schema);
  assert.equal(calls.sessions[0].model, undefined);
  assert.deepEqual(calls.sessions[0].systemMessage, {
    mode: "replace",
    content: "Extract keywords.",
  });
  assert.deepEqual(calls.sessions[0].tools, { availableTools: [] });
  assert.deepEqual(calls.deleted, ["session-0"]);
  assert.deepEqual(result.messages.at(-1).usage_metadata, {
    input_tokens: 10,
    output_tokens: 4,
    total_tokens: 14,
  });
  assert.equal(getCopilotUsage().premiumRequests, 1);
  assert.equal(getCopilotUsage().byModel["fake-model"].requests, 1);
});

test("structured output rejects responses that do not match the schema", async () => {
  const { client } = createFakeClient('{"sql":""}');
  const model = new ChatCopilot({ client }).withStructuredOutput(
    z.object({ sql: z.string().min(1) }),
  );

  await assert.rejects(model.invoke("Write SQL"), z.ZodError);
});
