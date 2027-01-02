import assert from "node:assert/strict";
import test from "node:test";
import { persistResults } from "../src/results/persistResults.js";

test("persists community rankings in their retrieval order", async () => {
  const queries = [];
  const transaction = async (callback) =>
    callback(async (sql, binds) => {
      queries.push({ sql, binds });
      if (sql.includes("INSERT INTO public.llm_usage")) {
        return { rows: [{ id: 12 }] };
      }
      if (sql.includes("INSERT INTO public.searches")) {
        return { rows: [{ id: 34 }] };
      }
      return { rows: [], rowCount: 0 };
    });

  await persistResults(
    [
      {
        question: "Find recent orders",
        path: [],
        keywords: ["orders"],
        sqlQuery: "SELECT 1",
        lexicalMatches: [],
        embeddingMatches: [],
        fusedMatches: [],
        communityMatches: [
          { id: 4, community_name: "orders", score: 0.92 },
          { id: 8, community_name: "shipping", score: 0.81 },
        ],
        schemaKeywordMatches: [
          { id: 8, community_name: "shipping", score: 2 },
          { id: 4, community_name: "orders", score: 1 },
        ],
      },
    ],
    { byModel: {} },
    transaction,
  );

  const searchInsert = queries.find(({ sql }) =>
    sql.includes("INSERT INTO public.searches"),
  );
  assert.deepEqual(JSON.parse(searchInsert.binds[7]), [
    { id: 4, community_name: "orders", score: 0.92 },
    { id: 8, community_name: "shipping", score: 0.81 },
  ]);
  assert.deepEqual(JSON.parse(searchInsert.binds[8]), [
    { id: 8, community_name: "shipping", score: 2 },
    { id: 4, community_name: "orders", score: 1 },
  ]);
});
