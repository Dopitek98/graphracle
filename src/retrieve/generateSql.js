import { z } from "zod";
import { executeQuery } from "../config/oracleDatabase.js";
import { createCopilotStructuredAgent } from "../llm/chatCopilot.js";

const sqlAgent = createCopilotStructuredAgent({
  name: "sql_generator",
  schema: z.object({ sql: z.string().min(1) }),
  model: process.env.COPILOT_MODEL,
  prompt: `Write one valid, read-only Oracle SQL query that answers the user's question.

Use only the supplied tables and their columns. Respect the Dijkstra path when choosing joins and join keys. The DDL contains column types, definitions, indexes, primary keys, foreign keys, and constraints. Do not invent schema details.

If the user did not request a row count, limit the result to 100 rows using Oracle syntax (FETCH FIRST 100 ROWS ONLY, equivalent to LIMIT 100). Return only the SQL query in the sql field; do not include markdown or explanations.`,
});

export function getTableNamesFromPath(pathState) {
  if (!Array.isArray(pathState?.tables)) {
    throw new TypeError("Dijkstra path must contain a tables array");
  }

  const tableNames = [...new Set(pathState.tables)];
  if (
    tableNames.some(
      (tableName) =>
        typeof tableName !== "string" || tableName.trim().length === 0,
    )
  ) {
    throw new TypeError("Dijkstra path tables must be non-empty strings");
  }
  if (tableNames.length === 0) {
    throw new Error("Dijkstra path does not contain any tables");
  }

  return tableNames;
}

export async function fetchUsedTables(pathState) {
  const tableNames = getTableNamesFromPath(pathState);
  const schemaName = (process.env.DB_ORACLE_SCHEMA ?? "HR").toUpperCase();
  const tableBinds = Object.fromEntries(
    tableNames.map((tableName, index) => [`table${index}`, tableName]),
  );
  const tablePlaceholders = tableNames
    .map((_, index) => `:table${index}`)
    .join(", ");
  const binds = { schemaName, ...tableBinds };

  const [tableResult, indexResult] = await Promise.all([
    executeQuery(
      `SELECT t.TABLE_NAME, DBMS_METADATA.GET_DDL('TABLE', t.TABLE_NAME, t.OWNER) AS TABLE_DDL
       FROM ALL_TABLES t
       WHERE t.OWNER = :schemaName
         AND t.TABLE_NAME IN (${tablePlaceholders})
       ORDER BY t.TABLE_NAME`,
      binds,
    ),
    executeQuery(
      `SELECT i.TABLE_NAME, DBMS_METADATA.GET_DDL('INDEX', i.INDEX_NAME, i.OWNER) AS INDEX_DDL
       FROM ALL_INDEXES i
       WHERE i.TABLE_OWNER = :schemaName
         AND i.TABLE_NAME IN (${tablePlaceholders})
       ORDER BY i.TABLE_NAME, i.INDEX_NAME`,
      binds,
    ),
  ]);

  const indexesByTable = new Map();
  for (const row of indexResult.rows) {
    const indexes = indexesByTable.get(row.TABLE_NAME) ?? [];
    indexes.push(row.INDEX_DDL);
    indexesByTable.set(row.TABLE_NAME, indexes);
  }

  const tablesByName = new Map(
    tableResult.rows.map((row) => [row.TABLE_NAME, row]),
  );
  const missingTables = tableNames.filter(
    (tableName) => !tablesByName.has(tableName),
  );
  if (missingTables.length > 0) {
    throw new Error(
      `Could not find DDL for ${schemaName}.${missingTables.join(", ")}`,
    );
  }

  return tableNames.map((tableName) => {
    const table = tablesByName.get(tableName);
    const indexDdl = indexesByTable.get(tableName) ?? [];
    return {
      tableName,
      ddl: [table.TABLE_DDL, ...indexDdl].join("\n"),
    };
  });
}

export async function generateSql({ question, path, usedTables }) {
  if (typeof question !== "string" || question.trim().length === 0) {
    throw new TypeError("question must be a non-empty string");
  }
  if (!Array.isArray(usedTables) || usedTables.length === 0) {
    throw new TypeError("usedTables must contain table DDL");
  }

  const { structuredResponse } = await sqlAgent.invoke({
    messages: [
      {
        role: "user",
        content: `User question:
${question}

Dijkstra path:
${JSON.stringify(path)}

Table DDL:
${JSON.stringify(usedTables)}`,
      },
    ],
  });

  const sqlQuery = structuredResponse.sql.trim();
  if (!/^(SELECT|WITH)\b/i.test(sqlQuery)) {
    throw new Error("SQL generation must return a SELECT or WITH query");
  }

  return { sqlQuery };
}
