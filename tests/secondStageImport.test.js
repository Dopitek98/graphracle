import assert from "node:assert/strict";
import test from "node:test";
import { classifyIndirectMatch } from "../src/secondStageImport.js";

test("classifies five-value indirect matches with their relationship weights", () => {
  assert.deepEqual(classifyIndirectMatch(5), {
    matches: 5,
    type: "certain_indirect_match",
    weight: 1.3,
  });
  assert.deepEqual(classifyIndirectMatch(4), {
    matches: 4,
    type: "average_indirect_match",
    weight: 1.5,
  });
  assert.deepEqual(classifyIndirectMatch(3), {
    matches: 3,
    type: "weak_indirect_match",
    weight: 1.7,
  });
});

test("does not classify fewer than three or more than five matches", () => {
  assert.equal(classifyIndirectMatch(2), undefined);
  assert.equal(classifyIndirectMatch(6), undefined);
});
