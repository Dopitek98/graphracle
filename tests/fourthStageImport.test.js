import assert from "node:assert/strict";
import test from "node:test";
import { createInitialSearchTerms } from "../src/fourthStageImport.js";

test("creates singular and plural terms from identifier suffixes", () => {
  assert.deepEqual(
    [...createInitialSearchTerms("SOMETHING_ID")].sort(),
    ["something", "somethings"],
  );
  assert.deepEqual(
    [...createInitialSearchTerms("DEPARTMENTS")].sort(),
    ["department", "departments"],
  );
});

test("creates both noun and name phrases for name identifiers", () => {
  assert.deepEqual(
    [...createInitialSearchTerms("SOMETHING_NAME")].sort(),
    [
      "something",
      "something name",
      "somethings",
      "somethings name",
    ],
  );
});
