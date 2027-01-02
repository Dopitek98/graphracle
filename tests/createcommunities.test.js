import assert from "node:assert/strict";
import test from "node:test";
import { buildCommunityAssignments } from "../src/import/createcommunities.js";

test("maps community table labels onto matching app graph table identities", () => {
  const result = buildCommunityAssignments(
    [
      { identity: "table-a", community: "community_1" },
      { identity: "table-from-other-graph", community: "community_2" },
      { identity: "table-b", community: "community_1" },
    ],
    ["table-a", "table-b", "app-only-table"],
  );

  assert.deepEqual(result, {
    assignments: [
      { identity: "table-a", community: "community_1" },
      { identity: "table-b", community: "community_1" },
    ],
    unmatchedCommunityTables: 1,
  });
});

test("rejects missing assignments and duplicate table identities", () => {
  assert.throws(
    () =>
      buildCommunityAssignments(
        [{ identity: "table-a", community: "" }],
        ["table-a"],
      ),
    /must be a non-empty string/,
  );
  assert.throws(
    () =>
      buildCommunityAssignments(
        [
          { identity: "table-a", community: "community_1" },
          { identity: "table-a", community: "community_2" },
        ],
        ["table-a"],
      ),
    /duplicate Table identity/,
  );
});
