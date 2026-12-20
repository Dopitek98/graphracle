import { z } from "zod";
import { ChatCopilot } from "../llm/chatCopilot.js";

const QuestionsSchema = z.array(z.string().trim().min(1)).min(1);

const prompt = `You are an expert data analyst.

Your task is to decompose the user's natural-language question into smaller, logically independent analytical tasks before SQL generation.

Rules:
- Prefer a single analytical task whenever possible.
- Split only when the question contains distinct analytical objectives that cannot reasonably be answered by a single SQL query.
- Keep related entities, metrics, dimensions, filters, and aggregations together to preserve their relationships during graph-based schema retrieval.
- Do not split comparisons, calculations, or intermediate operations into separate tasks unnecessarily.
- Ensure each task is self-contained, unambiguous, and preserves all relevant context from the original question.
- Do not introduce assumptions or generate SQL.

Return only a JSON array of natural-language questions.`;

export function createQueryDecomposer({ client, model } = {}) {
  const llm = new ChatCopilot({
    model: model ?? process.env.COPILOT_MODEL,
    client,
  });

  return async function decomposeQuery(question) {
    if (typeof question !== "string" || question.trim().length === 0) {
      throw new TypeError("question must be a non-empty string");
    }

    const response = await llm.invoke([
      { role: "system", content: prompt },
      { role: "user", content: `User question: ${question}` },
    ]);
    if (typeof response.content !== "string") {
      throw new TypeError("Query decomposition response must be a JSON string");
    }

    let parsedQuestions;
    try {
      parsedQuestions = JSON.parse(response.content);
    } catch (error) {
      throw new Error("Query decomposition returned invalid JSON", {
        cause: error,
      });
    }
    return QuestionsSchema.parse(parsedQuestions);
  };
}

export const decomposeQuery = createQueryDecomposer();
