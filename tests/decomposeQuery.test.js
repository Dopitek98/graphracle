import assert from "node:assert/strict";
import test from "node:test";
import { createQueryDecomposer } from "../src/retrieve/decomposeQuery.js";

function createFakeClient(content) {
  const calls = { sessions: [], sends: [] };
  const client = {
    async createSession(options) {
      calls.sessions.push(options);
      const listeners = [];
      return {
        sessionId: "decompose-session",
        on(type, listener) {
          listeners.push({ type, listener });
          return () => {};
        },
        async sendAndWait(message) {
          calls.sends.push(message);
          for (const { type, listener } of listeners) {
            if (type === "assistant.usage") {
              listener({ data: { inputTokens: 1, outputTokens: 1 } });
            }
          }
          return { data: { content } };
        },
        async disconnect() {},
      };
    },
    async deleteSession() {},
  };
  return { client, calls };
}

test("decomposes a question into a validated array of self-contained tasks", async () => {
  const { client, calls } = createFakeClient(
    '["How many employees are there?","What is the average salary of employees?"]',
  );
  const decomposeQuery = createQueryDecomposer({ client });

  assert.deepEqual(
    await decomposeQuery("How many employees are there and what is their average salary?"),
    [
      "How many employees are there?",
      "What is the average salary of employees?",
    ],
  );
  assert.equal(
    calls.sends[0].prompt,
    "User question: How many employees are there and what is their average salary?",
  );
  assert.equal("responseSchema" in calls.sends[0], false);
  assert.match(
    calls.sessions[0].systemMessage.content,
    /Prefer a single analytical task whenever possible/,
  );
  assert.match(
    calls.sessions[0].systemMessage.content,
    /Return only a JSON array of natural-language questions/,
  );
});

test("rejects empty questions and empty decompositions", async () => {
  const { client } = createFakeClient("[]");
  const decomposeQuery = createQueryDecomposer({ client });

  await assert.rejects(decomposeQuery(" "), TypeError);
  await assert.rejects(decomposeQuery("A question"), /array to have >=1 items/);
});
