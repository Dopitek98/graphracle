import assert from "node:assert/strict";
import test from "node:test";
import { aggregateRelatedEdges } from "../community/createCommunityGraph.js";

test("aggregates relationship weights by directed table pair", () => {
  const related = aggregateRelatedEdges([
    { source: "table-a", target: "table-b", type: "foreign_key", sourceSchema: "HR" },
    { source: "table-a", target: "table-b", type: "foreign_key", sourceSchema: "HR" },
    { source: "table-a", target: "table-b", type: "weak_indirect_match", sourceSchema: "HR" },
    { source: "table-a", target: "table-b", type: "average_indirect_match", sourceSchema: "HR" },
    { source: "table-a", target: "table-b", type: "certain_indirect_match", sourceSchema: "HR" },
    { source: "table-b", target: "table-a", type: "weak_indirect_match", sourceSchema: "HR" },
  ]);

  assert.deepEqual(related, [
    {
      source: "table-a",
      target: "table-b",
      sourceSchema: "HR",
      weight: 10.5,
      identity: JSON.stringify(["related", "table-a", "table-b"]),
      value: 10.5,
    },
    {
      source: "table-b",
      target: "table-a",
      sourceSchema: "HR",
      weight: 1,
      identity: JSON.stringify(["related", "table-b", "table-a"]),
      value: 1,
    },
  ]);
});

test("does not create self-edges and rejects unrecognized relationship types", () => {
  assert.deepEqual(
    aggregateRelatedEdges([
      { source: "table-a", target: "table-a", type: "foreign_key" },
    ]),
    [],
  );
  assert.throws(
    () =>
      aggregateRelatedEdges([
        { source: "table-a", target: "table-b", type: "column" },
      ]),
    /Unsupported relationship type: column/,
  );
});

test("sums two foreign keys and a weak match to seven", () => {
  const [related] = aggregateRelatedEdges([
    { source: "table-a", target: "table-b", type: "foreign_key" },
    { source: "table-a", target: "table-b", type: "foreign_key" },
    { source: "table-a", target: "table-b", type: "weak_indirect_match" },
  ]);

  assert.equal(related.weight, 7);
});
