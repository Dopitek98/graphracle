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
