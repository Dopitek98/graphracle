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
