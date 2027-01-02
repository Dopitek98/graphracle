import assert from "node:assert/strict";
import test from "node:test";
import { reciprocalRankFusion } from "../src/retrieve/reciprocalRankFusion.js";

test("fuses ranked matches per keyword and removes duplicate table/node pairs", () => {
  const results = reciprocalRankFusion({
    keywords: ["employee"],
    lexicalMatches: [
      {
        keyword: "employee",
        table_name: "EMPLOYEES",
        node_name: "EMPLOYEES",
        matched_word: "employee",
        score: 1,
      },
      {
        keyword: "employee",
        table_name: "JOB_HISTORY",
        node_name: "EMPLOYEE_ID",
        matched_word: "employee",
        score: 1,
      },
    ],
    embeddingMatches: [
      {
        keyword: "employee",
        table_name: "JOB_HISTORY",
        node_name: "EMPLOYEE_ID",
        matched_word: "employee",
        score: 0.8,
      },
      {
        keyword: "employee",
        table_name: "EMPLOYEES",
        node_name: "EMPLOYEES",
        matched_word: "employee",
        score: 0.7,
      },
    ],
  });

  assert.deepEqual(results, [
    {
      keyword: "employee",
      table_name: "EMPLOYEES",
      node_name: "EMPLOYEES",
    },
    {
      keyword: "employee",
      table_name: "JOB_HISTORY",
      node_name: "EMPLOYEE_ID",
    },
  ]);
});

test("returns no more than five matches for each keyword", () => {
  const results = reciprocalRankFusion({
    keywords: ["employee"],
    lexicalMatches: Array.from({ length: 6 }, (_, index) => ({
      keyword: "employee",
      table_name: `TABLE_${index}`,
      node_name: `NODE_${index}`,
    })),
    embeddingMatches: [],
  });

  assert.equal(results.length, 5);
  assert.ok(
    results.every(
      (match) =>
        Object.keys(match).sort().join(",") ===
        "keyword,node_name,table_name",
    ),
  );
});

test("applies descending community multipliers before ranking entities", () => {
  const results = reciprocalRankFusion({
    keywords: ["order"],
    lexicalMatches: [
      { keyword: "order", table_name: "BASELINE", node_name: "BASELINE" },
      {
        keyword: "order",
        table_name: "TOP_COMMUNITY",
        node_name: "TOP_COMMUNITY",
        communities_id: 10,
      },
      {
        keyword: "order",
        table_name: "SECOND_COMMUNITY",
        node_name: "SECOND_COMMUNITY",
        communities_id: 20,
      },
      {
        keyword: "order",
        table_name: "THIRD_COMMUNITY",
        node_name: "THIRD_COMMUNITY",
        communities_id: 30,
      },
      {
        keyword: "order",
        table_name: "UNBOOSTED_COMMUNITY",
        node_name: "UNBOOSTED_COMMUNITY",
        communities_id: 40,
      },
    ],
    embeddingMatches: [],
    communityMatches: [
      { id: 10 },
      { id: 20 },
      { id: 30 },
      { id: 40 },
    ],
  });

  assert.deepEqual(
    results.map(({ table_name }) => table_name),
    [
      "TOP_COMMUNITY",
      "SECOND_COMMUNITY",
      "THIRD_COMMUNITY",
      "BASELINE",
      "UNBOOSTED_COMMUNITY",
    ],
  );
});
