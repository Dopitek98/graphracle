import { z } from "zod";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { executeQuery } from "../config/oracleDatabase.js";
import { createCopilotStructuredAgent } from "../llm/chatCopilot.js";

dotenv.config({ path: fileURLToPath(new URL("./.env", import.meta.url)) });

const SAMPLE_ROW_LIMIT = 5;

const QueryAssessmentSchema = z.object({
  sufficient: z.boolean(),
  reason: z.string().trim().min(1),
});

const queryAssessmentAgent = createCopilotStructuredAgent({
  name: "query_result_analyzer",
  schema: QueryAssessmentSchema,
  model: process.env.COPILOT_MODEL,
  prompt: `Compare the user's question with the generated SQL and its sample result rows.

Decide whether the SQL and returned rows provide the information the user asked for.
Mark the result insufficient if the query misses a requested entity, field, filter,
calculation, comparison, or ordering, or if no rows were returned and the question
requires matching records. Do not treat a small sample alone as evidence that the full
query is incorrect. Give a concise reason for your decision.

Return the assessment in the required JSON format.`,
});

export function isQueryPostAnalysisEnabled() {
  return process.env.ALLOW_QUERY_POST_ANALYSIS?.trim().toLowerCase() === "true";
}

export function createQueryAnalyzer({
  queryRunner = (sqlQuery, options) => executeQuery(sqlQuery, [], options),
  reviewer = queryAssessmentAgent,
  isEnabled = isQueryPostAnalysisEnabled,
} = {}) {
  return async function analyzeQuery({ question, sqlQuery }) {
    if (!isEnabled()) return {};

    if (typeof question !== "string" || question.trim().length === 0) {
      throw new TypeError("question must be a non-empty string");
    }
    if (typeof sqlQuery !== "string" || sqlQuery.trim().length === 0) {
      throw new TypeError("sqlQuery must be a non-empty string");
    }
    if (!/^(SELECT|WITH)\b/i.test(sqlQuery.trim())) {
      throw new Error("Post-analysis only supports SELECT or WITH queries");
    }

    const result = await queryRunner(sqlQuery, { maxRows: SAMPLE_ROW_LIMIT });
    if (!Array.isArray(result?.rows)) {
      throw new TypeError("Oracle query execution did not return a rows array");
    }
    const rows = result.rows.slice(0, SAMPLE_ROW_LIMIT);
    const { structuredResponse } = await reviewer.invoke({
      messages: [
        {
          role: "user",
          content: `User question:
${question}

Generated SQL:
${sqlQuery}

Up to five result rows:
${JSON.stringify(rows)}`,
        },
      ],
    });

    return {
      queryRows: rows,
      queryAnalysis: {
        sufficient: structuredResponse.sufficient,
        ...(structuredResponse.sufficient
          ? {}
          : { reason: structuredResponse.reason }),
      },
    };
  };
}

export const analyzeQuery = createQueryAnalyzer();
