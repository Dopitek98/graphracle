import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDescriptionPrompt,
  createCommunitiesDescriptions,
  groupCommunityTables,
} from "../src/import/createCommunitiesDescriptions.js";

test("builds a table-based description prompt without community labels", () => {
  const prompt = buildDescriptionPrompt(["REPORTS", "REPORT_RUNS"]);

  assert.match(prompt, /REPORTS, REPORT_RUNS/);
  assert.match(prompt, /only useful subject and purpose information/);
  assert.doesNotMatch(prompt, /Community:/);
  assert.doesNotMatch(prompt, /community_/);
});

test("groups and sorts table names by community", () => {
  assert.deepEqual(
    groupCommunityTables([
      { community: "community_2", tableName: "ORDERS" },
      { community: "community_1", tableName: "CUSTOMERS" },
      { community: "community_2", tableName: "ORDER_ITEMS" },
      { community: "community_1", tableName: "CUSTOMERS" },
    ]),
    [
      { name: "community_1", tableNames: ["CUSTOMERS"] },
      { name: "community_2", tableNames: ["ORDER_ITEMS", "ORDERS"] },
    ],
  );
});

test("rejects table names that cannot map to one community", () => {
  assert.throws(
    () =>
      groupCommunityTables([
        { community: "community_1", tableName: "ORDERS" },
        { community: "community_2", tableName: "ORDERS" },
      ]),
    /belongs to multiple communities/,
  );
});

test("generates and saves community metadata, then assigns terms to its id", async () => {
  const queries = [];
  const transactionQueries = [];
  const communityRows = [
    { community: '"community_1"', table_name: '"CUSTOMERS"' },
    { community: '"community_1"', table_name: '"ORDERS"' },
  ];
  let nextId = 10;
  const result = await createCommunitiesDescriptions({
    query: async (sql) => {
      queries.push(sql);
      return sql.includes("SELECT community, table_name")
        ? { rows: communityRows }
        : { rows: [] };
    },
    transaction: async (callback) =>
      callback(async (sql, binds) => {
        transactionQueries.push({ sql, binds });
        if (sql.includes("INSERT INTO public.communities")) {
          return { rows: [{ id: nextId++ }], rowCount: 1 };
        }
        return {
          rows: [],
          rowCount: sql.includes("UPDATE public.terms") && !sql.includes("SET communities_id = NULL")
            ? binds[1].length
            : 0,
        };
      }),
    descriptionGenerator: async ({ name, tableNames }) =>
      `${name}: ${tableNames.join(", ")}`,
    keywordGenerator: async () => [" Customer ", "orders", "customer"],
    embeddings: {
      embedDocuments: async (texts) =>
        texts.map(() => Array(1024).fill(0.25)),
    },
  });

  assert.deepEqual(result, { communityCount: 1, termCount: 2 });
  const savedCommunity = transactionQueries.find(({ sql }) =>
    sql.includes("INSERT INTO public.communities"),
  );
  assert.equal(savedCommunity.binds[0], "community_1");
  assert.equal(savedCommunity.binds[1], "community_1: CUSTOMERS, ORDERS");
  assert.deepEqual(savedCommunity.binds[3], ["customer", "orders"]);
  assert.deepEqual(
    transactionQueries.find(
      ({ sql }) => sql.includes("UPDATE public.terms") && sql.includes("ANY"),
    ).binds,
    [10, ["CUSTOMERS", "ORDERS"]],
  );
  assert.equal(queries.length, 3);
});
