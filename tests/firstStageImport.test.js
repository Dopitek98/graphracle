import assert from "node:assert/strict";
import test from "node:test";
import { generateSampleQuery } from "../src/import/firstStageImport.js";

test("uses JSON-generated empty CLOBs for missing JSON aggregates", () => {
  const query = generateSampleQuery("HR", "EMPLOYEES");

  assert.equal(
    (query.match(/JSON_ARRAY\(NULL ABSENT ON NULL RETURNING CLOB\)/g) ?? [])
      .length,
    2,
  );
  assert.doesNotMatch(query, /TO_CLOB\('\[\]'\)/);
});
