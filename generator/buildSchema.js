import { buildGraphModel } from "../src/graphImport.js";
import { bridges, domains } from "./catalog.js";

const SCHEMA = "SYNTHETIC_INDUSTRY";
const words = (identifier) => identifier.toLowerCase().replaceAll("_", " ");
const primaryKey = (table) => `${table}_ID`;
const foreignKey = (table, name = primaryKey(table)) => ({
  name,
  type: "NUMBER",
  description: `Reference to ${words(table)}.`,
  table,
});

function attribute(name) {
  const type = /_DATE$/.test(name) ? "DATE"
    : /_(AMOUNT|COUNT|SCORE|YEAR|SIZE|SEQUENCE|KM|KWH)$/.test(name) ? "NUMBER"
    : "VARCHAR2(255)";
  return { name, type, description: `${words(name)} recorded for this entry.` };
}

function tableMetadata(tableName, tableComment, otherColumns) {
  const id = primaryKey(tableName);
  const columns = [
    { name: id, type: "NUMBER", description: `Unique identifier for ${words(tableName)}.` },
    ...otherColumns,
  ];
  const clauses = [
    ...columns.map(({ name, type }) => `${name} ${type}`),
    `PRIMARY KEY (${id})`,
    ...otherColumns.filter(({ table }) => table).map(({ name, table }) =>
      `FOREIGN KEY (${name}) REFERENCES ${table} (${primaryKey(table)})`,
    ),
  ];

  return {
    tableName,
    tableComment,
    ddl: `CREATE TABLE ${SCHEMA}.${tableName} (${clauses.join(", ")})`,
    columnComments: columns.map(({ name, description }) => ({
      columnName: name,
      comment: description,
    })),
  };
}

export function buildSyntheticSchema() {
  const tables = [];
  const domainByTable = new Map();

  for (const [domain, { entities, details, siblingKeys }] of Object.entries(domains)) {
    const entityNames = new Set(entities.map(([name]) => name));
    const addTable = (name, description, columns) => {
      tables.push(tableMetadata(name, description, columns));
      domainByTable.set(name, domain);
    };

    for (const [entity, field, parentOrAttribute] of entities) {
      const bridge = bridges[entity];
      addTable(entity, `${words(domain)} master data for ${words(entity)}.`, [
        entityNames.has(parentOrAttribute) ? foreignKey(parentOrAttribute) : attribute(parentOrAttribute),
        bridge ? foreignKey(...bridge) : attribute(field),
      ]);

      for (const [detail, detailField] of details) {
        const sibling = siblingKeys[detail];
        addTable(`${entity}_${detail}`, `${words(detail)} records for ${words(entity)}.`, [
          foreignKey(entity),
          sibling ? foreignKey(`${entity}_${sibling}`) : attribute(detailField),
        ]);
      }
    }
  }

  const model = buildGraphModel([
    { id: "synthetic-industry", result: { rows: [{ JSON_DOC: { schema: SCHEMA, tables } }] } },
  ], SCHEMA);

  for (const node of [...model.tables, ...model.columns]) {
    node.domain = domainByTable.get(node.table ?? node.name);
  }
  return model;
}
