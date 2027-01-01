import assert from "node:assert/strict";
import test from "node:test";
import { buildSyntheticSchema } from "../generator/buildSchema.js";

const model = buildSyntheticSchema();
const columns = new Map(model.columns.map((column) => [column.identity, column]));
const foreignKeyEdges = model.edges.filter(({ type }) => type === "foreign_key");

test("generates a repeatable 600-table schema with three distinct owned columns per table", () => {
  assert.equal(model.tables.length, 600);
  assert.notEqual(model.schema, "HR");
  assert.equal(new Set(model.tables.map(({ identity }) => identity)).size, 600);
  assert.equal(model.columns.length, 1_800);
  assert.equal(columns.size, 1_800);
  assert.deepEqual(buildSyntheticSchema(), model);

  const ownership = new Map();
  for (const { source, target, type } of model.edges) {
    if (type !== "column") continue;
    assert.equal(columns.get(target).tableIdentity, source);
    const owned = ownership.get(source) ?? [];
    owned.push(target);
    ownership.set(source, owned);
  }
  for (const table of model.tables) {
    assert.equal(ownership.get(table.identity).length, 3, table.name);
    assert.equal(new Set(ownership.get(table.identity)).size, 3, table.name);
  }
});

test("links primary keys across tables, with connected domains and sparse bridges", () => {
  const expectedDomains = ["automotive", "logistics", "clients", "data_extraction", "reporting", "payments"];
  const domains = new Map(expectedDomains.map((domain) => [domain, []]));
  for (const table of model.tables) domains.get(table.domain).push(table.identity);

  const constraints = Map.groupBy(foreignKeyEdges, ({ constraintIdentity }) => constraintIdentity);
  const neighbors = new Map(model.tables.map(({ identity }) => [identity, new Set()]));
  const bridges = [];
  for (const pair of constraints.values()) {
    assert.equal(pair.length, 2);
    const [forward, reverse] = pair;
    const source = columns.get(forward.source);
    const target = columns.get(forward.target);
    assert.notEqual(source.tableIdentity, target.tableIdentity);
    assert.equal(target.name, `${target.table}_ID`);
    assert.equal(reverse.source, forward.target);
    assert.equal(reverse.target, forward.source);

    if (source.domain !== target.domain) {
      bridges.push([source.table, target.table]);
    } else {
      neighbors.get(source.tableIdentity).add(target.tableIdentity);
      neighbors.get(target.tableIdentity).add(source.tableIdentity);
    }
  }
  assert.deepEqual(bridges.sort(), [
    ["BILLING_ACCOUNT", "CLIENT_ACCOUNT"],
    ["FULFILLMENT_REPORT", "SHIPMENT_EXTRACT"],
    ["OUTBOUND_SHIPMENT", "VEHICLE_ORDER"],
    ["REVENUE_REPORT", "PAYMENT_TRANSACTION"],
    ["SHIPMENT_EXTRACT", "OUTBOUND_SHIPMENT"],
    ["VEHICLE_ORDER", "CLIENT_ACCOUNT"],
  ]);
  for (const [domain, tables] of domains) {
    assert.equal(tables.length, 100);
    const visited = new Set([tables[0]]);
    for (const table of visited) {
      for (const neighbor of neighbors.get(table)) visited.add(neighbor);
    }
    assert.equal(visited.size, tables.length, domain);
  }
});
