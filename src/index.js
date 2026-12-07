import dotenv from "dotenv";
dotenv.config();

import {
  initializeDatabase as initializeOracleDatabase,
  executeQuery,
  closeDatabase as closeOracleDatabase,
} from "./config/oracleDatabase.js";
import {
  initializeDatabase as initializeAgeDatabase,
  importGraph,
  closeDatabase as closeAgeDatabase,
} from "./config/postgresAgeDatabase.js";
import { BatchQueryManager } from "./BatchQueryManager.js";
import { buildGraphModel } from "./graphImport.js";

// Generate sample query
function generateSampleQuery(schemaName = "HR", tableName = null) {
  return `
SELECT JSON_OBJECT(
  'schema' VALUE UPPER('${schemaName}'),
  'tables' VALUE NVL((
    SELECT JSON_ARRAYAGG(
      JSON_OBJECT(
        'tableName' VALUE t.TABLE_NAME,
        'ddl' VALUE DBMS_METADATA.GET_DDL('TABLE', t.TABLE_NAME, t.OWNER),
        'tableComment' VALUE tc.COMMENTS,
        'columnComments' VALUE NVL((
          SELECT JSON_ARRAYAGG(
            JSON_OBJECT(
              'columnName' VALUE cc.COLUMN_NAME,
              'comment' VALUE cc.COMMENTS
            )
            ORDER BY cc.COLUMN_NAME
            RETURNING CLOB
          )
          FROM ALL_COL_COMMENTS cc
          WHERE cc.OWNER = t.OWNER
            AND cc.TABLE_NAME = t.TABLE_NAME
            AND cc.COMMENTS IS NOT NULL
        ), TO_CLOB('[]')) FORMAT JSON
        RETURNING CLOB
      )
      ORDER BY t.TABLE_NAME
      RETURNING CLOB
    )
    FROM ALL_TABLES t
    LEFT JOIN ALL_TAB_COMMENTS tc
      ON tc.OWNER = t.OWNER
      AND tc.TABLE_NAME = t.TABLE_NAME
    WHERE t.OWNER = UPPER('${schemaName}')
      ${tableName ? `AND t.TABLE_NAME = UPPER('${tableName}')` : ""}
  ), TO_CLOB('[]')) FORMAT JSON
  RETURNING CLOB
) AS JSON_DOC
FROM DUAL`;
}

let oracleInitialized = false;
let ageInitialized = false;

try {
  await initializeOracleDatabase();
  oracleInitialized = true;
  console.log("✅ Database initialized successfully");

  await initializeAgeDatabase();
  ageInitialized = true;

  await executeQuery(`
BEGIN
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'STORAGE', FALSE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'TABLESPACE', FALSE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'SEGMENT_ATTRIBUTES', FALSE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'SQLTERMINATOR', TRUE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'CONSTRAINTS', TRUE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'REF_CONSTRAINTS', TRUE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'CONSTRAINTS_AS_ALTER', TRUE);
END;`);
  console.log("✅ PL/SQL setup block executed");

  // Fetch all table names from HR schema
  const tablesResult = await executeQuery(`
SELECT TABLE_NAME
FROM ALL_TABLES
WHERE OWNER = 'HR'
ORDER BY TABLE_NAME
  `);

  const tableNames = tablesResult.rows.map((row) => row.TABLE_NAME);
  console.log(
    `\n📋 Found ${tableNames.length} tables in HR schema:`,
    tableNames,
  );

  // Create batch manager: 10 concurrent queries, 10 minute limit, progress every 5 seconds
  const manager = new BatchQueryManager(10, 10, 5);

  // Add sample queries for each table found
  tableNames.forEach((tableName, index) => {
    manager.addQuery(generateSampleQuery("HR", tableName), `Q${index + 1}`);
  });

  // Execute all queries
  const report = await manager.executeAll();
  const failedQueries = manager.queries.filter(
    (query) => query.status !== "completed",
  );
  if (failedQueries.length > 0) {
    throw new Error(
      `Oracle query batch did not complete successfully: ${failedQueries
        .map((query) => `${query.queryId} (${query.status}): ${query.error?.message || "no result"}`)
        .join("; ")}`,
    );
  }

  const model = buildGraphModel(
    manager.queries.map((query) => ({
      id: query.queryId,
      result: query.result,
    })),
    "HR",
  );
  await importGraph(model, process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph");
  console.log(
    `✅ Imported ${model.tables.length} tables, ${model.columns.length} columns, and ${model.edges.length} graph edges into AGE`,
  );

  // Final report
  console.log("\n" + "=".repeat(60));
  console.log("📊 EXECUTION REPORT");
  console.log("=".repeat(60));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("❌ Error:", error);
  process.exitCode = 1;
} finally {
  let closeFailed = false;
  if (ageInitialized) {
    try {
      await closeAgeDatabase();
    } catch (error) {
      console.error("❌ Failed to close PostgreSQL AGE connection:", error);
      process.exitCode = 1;
      closeFailed = true;
    }
  }
  if (oracleInitialized) {
    try {
      await closeOracleDatabase();
    } catch (error) {
      console.error("❌ Failed to close Oracle connection:", error);
      process.exitCode = 1;
      closeFailed = true;
    }
  }
  if (!closeFailed) {
    console.log("\n✅ Database connections closed");
  }
}
