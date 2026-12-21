import assert from "node:assert/strict";
import test from "node:test";
import { getTableNamesFromPath } from "../src/retrieve/generateSql.js";

test("getTableNamesFromPath returns unique path tables in order", () => {
  assert.deepEqual(
    getTableNamesFromPath({
      tables: ["EMPLOYEES", "DEPARTMENTS", "EMPLOYEES"],
    }),
    ["EMPLOYEES", "DEPARTMENTS"],
  );
});

test("getTableNamesFromPath rejects missing and empty table lists", () => {
  assert.throws(() => getTableNamesFromPath({ path: [] }), TypeError);
  assert.throws(
    () => getTableNamesFromPath({ tables: [] }),
    /does not contain any tables/,
  );
});

test("getTableNamesFromPath rejects invalid table names", () => {
  assert.throws(
    () => getTableNamesFromPath({ tables: ["EMPLOYEES", " "] }),
    /non-empty strings/,
  );
});
