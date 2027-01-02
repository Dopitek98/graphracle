import assert from "node:assert/strict";
import test from "node:test";
import { createGraphPositions } from "../visual/graphWorker.js";

test("positions table columns in separate table clusters", () => {
  const positions = createGraphPositions(
    [
      ["table-a", "HR", "EMPLOYEES"],
      ["table-b", "HR", "DEPARTMENTS"],
    ],
    [
      ["table-a", "HR", "EMPLOYEES"],
      ["table-b", "HR", "DEPARTMENTS"],
    ],
  );

  assert.equal(positions.length, 8);
  assert.ok(positions[0] < positions[2]);
  assert.ok(positions[4] < positions[6]);
  assert.equal(positions[0], positions[4]);
  assert.equal(positions[2], positions[6]);
  assert.ok(positions[5] > positions[1]);
  assert.ok(positions[7] > positions[3]);
});

test("calculates finite positions for a 700-table, 10,000-column graph", () => {
  const tables = Array.from({ length: 700 }, (_, index) => [
    `table-${index}`,
    "HR",
    `TABLE_${index}`,
  ]);
  const columns = Array.from({ length: 10000 }, (_, index) => {
    const tableIndex = index % tables.length;
    return [tables[tableIndex][0], "HR", tables[tableIndex][2]];
  });

  const positions = createGraphPositions(tables, columns);

  assert.equal(positions.length, (tables.length + columns.length) * 2);
  assert.ok(positions.every(Number.isFinite));
});

test("groups interleaved communities without reordering table coordinates", () => {
  const positions = createGraphPositions(
    [
      ["a1", "HR", "A1", "community_1"],
      ["b1", "HR", "B1", "community_2"],
      ["a2", "HR", "A2", "community_1"],
      ["b2", "HR", "B2", "community_2"],
    ],
    [],
  );
  const [a1, b1, a2, b2] = [0, 2, 4, 6].map((index) => positions[index]);
  assert.ok(a1 < a2 && a2 < b1 && b1 < b2);
  assert.ok(b1 - a2 > a2 - a1);
});

test("keeps table columns together while arranging tables by community", () => {
  const tables = [
    ["a1", "HR", "A1", "community_1"],
    ["b1", "HR", "B1", "community_2"],
    ["a2", "HR", "A2", "community_1"],
    ["b2", "HR", "B2", "community_2"],
  ];
  const columns = tables.flatMap(([identity, schema, name]) => [
    [identity, schema, name],
    [identity, schema, name],
  ]);
  const positions = createGraphPositions(tables, columns);
  const point = (nodeIndex) => [
    positions[nodeIndex * 2],
    positions[nodeIndex * 2 + 1],
  ];
  const distance = (left, right) =>
    Math.hypot(left[0] - right[0], left[1] - right[1]);
  const [a1, b1, a2, b2] = tables.map((_, index) => point(index));

  assert.ok(distance(a1, a2) < distance(a2, b1));
  assert.ok(distance(b1, b2) < distance(a2, b1));
  columns.forEach((_, index) => {
    const ownerIndex = Math.floor(index / 2);
    const columnPosition = point(tables.length + index);
    assert.ok(columnPosition[1] > point(ownerIndex)[1]);
  });
});
