import assert from "node:assert/strict";
import test from "node:test";
import {
  extractQueryWords,
  generateKeywordCombinations,
} from "../src/retrieve/findRelevantNodes.js";

test("extracts unique searchable words from the original query", () => {
  assert.deepEqual(
    extractQueryWords("Which customer orders include customer_id 123?"),
    ["customer", "orders", "include", "customer_id"],
  );
});

test("generates each keyword permutation from two through three terms", () => {
  assert.deepEqual(
    generateKeywordCombinations(["booking", "shipment", "order"]),
    [
      "booking shipment",
      "booking order",
      "shipment booking",
      "shipment order",
      "order booking",
      "order shipment",
      "booking shipment order",
      "booking order shipment",
      "shipment booking order",
      "shipment order booking",
      "order booking shipment",
      "order shipment booking",
    ],
  );
});

test("does not repeat keywords or generate combinations longer than three", () => {
  const combinations = generateKeywordCombinations([
    "booking",
    "shipment",
    "order",
    "customer",
  ]);

  assert.equal(combinations.length, 36);
  assert.ok(
    combinations.every((combination) => combination.split(" ").length <= 3),
  );
  assert.ok(
    combinations.every((combination) => combination.split(" ").length >= 2),
  );
  assert.equal(new Set(combinations).size, combinations.length);
});
