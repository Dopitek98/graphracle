import assert from "node:assert/strict";
import test from "node:test";
import { aggregateRelatedEdges, projectClusteringEdges } from "../community/createCommunityGraph.js";
import { assignCommunities } from "../community/leidenCommunities.js";
import { buildSyntheticSchema } from "../generator/buildSchema.js";
import { domains } from "../generator/catalog.js";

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

test("uses stored values and counts mirrored column relationships once for Leiden", () => {
  const edges = [
    { type: "foreign_key", source: "a", target: "b", value: "2.5", weight: 10,
      relationshipKey: "fk1", fromColumn: "a.id", toColumn: "b.ref" },
    { type: "foreign_key", source: "b", target: "a", value: 2.5,
      relationshipKey: "fk1", fromColumn: "b.ref", toColumn: "a.id" },
    { type: "related", source: "a", target: "b", value: 0 },
    { type: "related", source: "b", target: "a", value: 4 },
  ];
  assert.deepEqual(aggregateRelatedEdges(edges).map(({ value }) => value), [2.5, 6.5]);
  assert.deepEqual(projectClusteringEdges(edges).map(({ value }) => value), [1.25, 1.25, 0, 4]);
  assert.throws(() => aggregateRelatedEdges([{ ...edges[2], value: -1 }]), /Invalid relationship weight/);
});

test("respects relationship weights and resolution, and assigns isolated tables", () => {
  const tables = ["a", "b", "c", "d", "isolate"].map((identity) => ({ identity }));
  const edges = [
    { source: "a", target: "b", value: 20 },
    { source: "b", target: "c", value: 1 },
    { source: "c", target: "d", value: 20 },
    { source: "d", target: "a", value: 1 },
    { source: "d", target: "isolate", value: 0 },
  ];
  const coarse = assignCommunities(tables, edges);
  assert.equal(coarse.get("a"), coarse.get("b"));
  assert.equal(coarse.get("c"), coarse.get("d"));
  assert.equal(new Set(coarse.values()).size, 3);
  assert.notEqual(coarse.get("d"), coarse.get("isolate"));
  const reweighted = edges.map((edge) => ({ ...edge, value: edge.value ? 21 - edge.value : 0 }));
  const alternate = assignCommunities(tables, reweighted);
  assert.equal(alternate.get("a"), alternate.get("d"));
  assert.notEqual(alternate.get("a"), alternate.get("b"));
  assert.equal(new Set(assignCommunities(tables, edges, 10).values()).size, tables.length);
  assert.deepEqual(assignCommunities(tables.toReversed(), edges.toReversed()), coarse);
  assert.deepEqual([...assignCommunities(tables.slice(0, 2), []).values()], ["community_1", "community_2"]);
  assert.throws(() => assignCommunities(tables, edges, 0), /positive finite number/);
});

test("finds synthetic communities without using catalog domains as input", () => {
  const { tables, columns, edges } = buildSyntheticSchema();
  const owners = new Map(columns.map(({ identity, tableIdentity }) => [identity, tableIdentity]));
  const projected = projectClusteringEdges(edges.filter(({ type }) => type === "foreign_key")
    .map(({ type, source, target, value, constraintIdentity }) => ({
      type,
      source: owners.get(source),
      target: owners.get(target),
      fromColumn: source,
      toColumn: target,
      relationshipKey: JSON.stringify([constraintIdentity, ...[source, target].sort()]),
      value,
    })));
  const memberships = assignCommunities(tables.map(({ identity }) => ({ identity })), projected);
  const found = Map.groupBy(tables, ({ identity }) => memberships.get(identity));
  assert.ok(found.size >= Object.keys(domains).length);
  assert.equal(memberships.size, tables.length);

  const dominantDomainTotal = [...found.values()].reduce((total, members) => {
    const byDomain = Map.groupBy(members, ({ domain }) => domain);
    return total + Math.max(...[...byDomain.values()].map((group) => group.length));
  }, 0);
  assert.ok(dominantDomainTotal / tables.length >= 0.95);
});
