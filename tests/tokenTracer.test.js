import assert from "node:assert/strict";
import test from "node:test";
import { AIMessage } from "@langchain/core/messages";
import { TokenTracker } from "../src/util/tokenTracer.js";

test("tracks AI message usage metadata", () => {
  const tracker = new TokenTracker();
  tracker.handleLLMEnd({
    generations: [
      [
        {
          message: new AIMessage({
            content: "generated",
            usage_metadata: {
              input_tokens: 12,
              output_tokens: 5,
              total_tokens: 17,
            },
          }),
        },
      ],
    ],
  });

  assert.deepEqual(tracker.usage, {
    inputTokens: 12,
    outputTokens: 5,
    totalTokens: 17,
    modelCalls: 1,
    callsWithUsage: 1,
  });
});

test("uses provider usage when message usage is unavailable", () => {
  const tracker = new TokenTracker();
  tracker.handleLLMEnd({
    generations: [[{ text: "generated" }]],
    llmOutput: {
      tokenUsage: {
        promptTokens: 8,
        completionTokens: 3,
      },
    },
  });

  assert.deepEqual(tracker.usage, {
    inputTokens: 8,
    outputTokens: 3,
    totalTokens: 11,
    modelCalls: 1,
    callsWithUsage: 1,
  });
});

test("counts calls without usage without adding token totals", () => {
  const tracker = new TokenTracker();
  tracker.handleLLMEnd({ generations: [[{ text: "generated" }]] });

  assert.deepEqual(tracker.usage, {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    modelCalls: 1,
    callsWithUsage: 0,
  });
});
