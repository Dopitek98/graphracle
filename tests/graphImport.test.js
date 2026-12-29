import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildGraphModel } from "../src/graphImport.js";

const fixtureUrl = new URL(
  "../results/2026-12-06T17-34-42-801Z.txt",
  import.meta.url,
);

async function loadFixture() {
  const contents = await readFile(fixtureUrl, "utf8");
  return JSON.parse(contents);
}

test("builds the expected graph model from the HR Oracle result fixture", async () => {
  const fixture = await loadFixture();
  const model = buildGraphModel(
    fixture.map(({ id, result }) => ({ id, result })),
    "HR",
  );
  const repeatedModel = buildGraphModel(
    fixture.map(({ id, result }) => ({ id, result })),
    "HR",
  );

  assert.equal(model.tables.length, 7);
  assert.equal(model.columns.length, 35);
  assert.equal(model.edges.filter(({ type }) => type === "column").length, 35);
  assert.equal(
    model.edges.filter(({ type }) => type === "foreign_key").length,
    20,
  );
  assert.ok(
    model.tables.some(
      ({ identity, description }) =>
        identity === JSON.stringify(["Table", "HR", "EMPLOYEES"]) &&
        description.includes("Contains a self reference"),
    ),
  );
  assert.ok(
    model.columns.some(
      ({ identity, description }) =>
        identity ===
          JSON.stringify(["Column", "HR", "EMPLOYEES", "MANAGER_ID"]) &&
        description.includes("employee_id column"),
    ),
  );

  const foreignKeyEdges = model.edges.filter(
    ({ type }) => type === "foreign_key",
  );
  assert.ok(
    foreignKeyEdges.some(({ constraintIdentity }) =>
      constraintIdentity.includes("EMP_MANAGER_FK"),
    ),
  );
  assert.ok(
    foreignKeyEdges.every(({ value }) => value === 1),
  );
  assert.equal(
    new Set(model.edges.map(({ identity }) => identity)).size,
    model.edges.length,
  );
  assert.deepEqual(
    model.edges.map(({ identity }) => identity),
    repeatedModel.edges.map(({ identity }) => identity),
  );
});

test("uses quoted, schema-qualified DDL constraints and pairs composite/self FKs", () => {
  const model = buildGraphModel(
    [
      {
        id: "quoted",
        result: {
          rows: [
            {
              JSON_DOC: JSON.stringify({
                schema: "A",
                tables: [
                  {
                    tableName: "Mixed Case",
                    ddl: `CREATE TABLE "A"."Mixed Case" (
                      "Source ID" NUMBER,
                      "Another" NUMBER,
                      CONSTRAINT "FK composite" FOREIGN KEY ("Source ID", "Another")
                        REFERENCES "A"."Target" ("id.one", "other"),
                      CONSTRAINT "FK self" FOREIGN KEY ("Another")
                        REFERENCES "A"."Mixed Case" ("Source ID")
                    )`,
                    tableComment: null,
                    columnComments: [],
                  },
                  {
                    tableName: "Target",
                    ddl: `CREATE TABLE "A"."Target" ("id.one" NUMBER, "other" NUMBER)`,
                    tableComment: "target description",
                    columnComments: [],
                  },
                ],
              }),
            },
          ],
        },
      },
    ],
    "A",
  );

  const relationships = model.edges.filter(
    ({ type }) => type === "foreign_key",
  );
  assert.equal(relationships.length, 6);
  assert.equal(
    model.columns.find(({ name }) => name === "Source ID").identity,
    JSON.stringify(["Column", "A", "Mixed Case", "Source ID"]),
  );
  assert.equal(
    relationships.filter(({ constraintIdentity }) =>
      constraintIdentity.includes("FK composite"),
    ).length,
    4,
  );
  assert.equal(
    relationships.filter(({ constraintIdentity }) =>
      constraintIdentity.includes("FK self"),
    ).length,
    2,
  );
  assert.equal(
    model.tables.find(({ name }) => name === "Mixed Case").description,
    undefined,
  );
});

test("reads columns from Oracle global temporary table DDL", () => {
  const model = buildGraphModel(
    [
      {
        id: "temporary",
        result: {
          rows: [
            {
              JSON_DOC: JSON.stringify({
                schema: "A",
                tables: [
                  {
                    tableName: "TEMP_DATA",
                    ddl: `CREATE GLOBAL TEMPORARY TABLE "A"."TEMP_DATA" (
                      "ID" NUMBER,
                      "VALUE" VARCHAR2(100)
                    ) ON COMMIT DELETE ROWS`,
                    columnComments: [],
                  },
                ],
              }),
            },
          ],
        },
      },
    ],
    "A",
  );

  assert.deepEqual(
    model.columns.map(({ name }) => name),
    ["ID", "VALUE"],
  );
});

test("uses DDL instead of conflicting comments and reports unresolved references", async () => {
  const fixture = await loadFixture();
  const baseline = buildGraphModel(
    fixture.map(({ id, result }) => ({ id, result })),
    "HR",
  );
  const conflictingComments = fixture.map(({ id, result }) => {
    const document = JSON.parse(result.rows[0].JSON_DOC);
    if (document.tables[0].tableName === "COUNTRIES") {
      document.tables[0].columnComments.find(
        ({ columnName }) => columnName === "REGION_ID",
      ).comment = "Foreign key to DEPARTMENTS.DEPARTMENT_ID";
    }
    return {
      id,
      result: { rows: [{ JSON_DOC: JSON.stringify(document) }] },
    };
  });
  const model = buildGraphModel(conflictingComments, "HR");
  const countriesRegionColumn = model.columns.find(
    ({ schema, table, name }) =>
      schema === "HR" && table === "COUNTRIES" && name === "REGION_ID",
  );
  const regionsRegionColumn = model.columns.find(
    ({ schema, table, name }) =>
      schema === "HR" && table === "REGIONS" && name === "REGION_ID",
  );
  assert.ok(countriesRegionColumn);
  assert.ok(regionsRegionColumn);
  const foreignKeyIdentities = (graph) =>
    graph.edges
      .filter(({ type }) => type === "foreign_key")
      .map(({ identity }) => identity)
      .sort();
  assert.deepEqual(foreignKeyIdentities(model), foreignKeyIdentities(baseline));
  assert.ok(
    model.edges.some(
      ({ type, source, target }) =>
        type === "foreign_key" &&
        ((source === countriesRegionColumn.identity &&
          target === regionsRegionColumn.identity) ||
          (source === regionsRegionColumn.identity &&
            target === countriesRegionColumn.identity)),
    ),
  );

  const unresolvedResult = {
    id: "external",
    result: {
      rows: [
        {
          JSON_DOC: JSON.stringify({
            schema: "A",
            tables: [
              {
                tableName: "Local",
                ddl: `CREATE TABLE "A"."Local" ("id" NUMBER, CONSTRAINT "FK_EXT" FOREIGN KEY ("id") REFERENCES "B"."Remote" ("id"))`,
                columnComments: [],
              },
            ],
          }),
        },
      ],
    },
  };
  assert.throws(
    () => buildGraphModel([unresolvedResult], "A"),
    /Unresolved foreign-key references: B\.Remote \(id\)/,
  );
});

test("rejects malformed JSON documents and invalid column metadata", () => {
  assert.throws(
    () =>
      buildGraphModel(
        [{ id: "bad-json", result: { rows: [{ JSON_DOC: "{" }] } }],
        "HR",
      ),
    /Query bad-json: JSON_DOC is malformed/,
  );

  assert.throws(
    () =>
      buildGraphModel(
        [
          {
            id: "bad-column",
            result: {
              rows: [
                {
                  JSON_DOC: JSON.stringify({
                    schema: "HR",
                    tables: [
                      {
                        tableName: "T",
                        ddl: `CREATE TABLE "HR"."T" ("ID" NUMBER)`,
                        columnComments: [{ columnName: "OTHER", comment: "wrong" }],
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
        "HR",
      ),
    /does not match a DDL column/,
  );
});
