import { executeQuery } from "../config/oracleDatabase.js";
import { importGraph } from "../config/postgresDatabase.js";
import { BatchQueryManager } from "../util/batchQueryManager.js";
import { buildGraphModel } from "../graphImport.js";
import { getTableNames } from "../util/importUtils.js";

export function generateSampleQuery(schemaName = "HR", tableName = null) {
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
        ), JSON_ARRAY(NULL ABSENT ON NULL RETURNING CLOB)) FORMAT JSON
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
  ), JSON_ARRAY(NULL ABSENT ON NULL RETURNING CLOB)) FORMAT JSON
  RETURNING CLOB
) AS JSON_DOC
FROM DUAL`;
}

export async function firstStageImport(schemaName = "HR") {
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

  const tablesResult = await getTableNames(schemaName);

  const tableNames = tablesResult.rows.map((row) => row.TABLE_NAME);
  console.log(
    `\n📋 Found ${tableNames.length} tables in ${schemaName} schema:`,
    tableNames,
  );

  const manager = new BatchQueryManager(10, 10, 5);

  tableNames.forEach((tableName, index) => {
    manager.addQuery(
      generateSampleQuery(schemaName, tableName),
      `Q${index + 1}`,
    );
  });

  const report = await manager.executeAll();
  const failedQueries = manager.queries.filter(
    (query) => query.status !== "completed",
  );
  if (failedQueries.length > 0) {
    throw new Error(
      `Oracle query batch did not complete successfully: ${failedQueries
        .map(
          (query) =>
            `${query.queryId} (${query.status}): ${query.error?.message || "no result"}`,
        )
        .join("; ")}`,
    );
  }

  const model = buildGraphModel(
    manager.queries.map((query) => ({
      id: query.queryId,
      result: query.result,
    })),
    schemaName,
  );
  await importGraph(
    model,
    process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph",
  );
  console.log(
    `✅ Imported ${model.tables.length} tables, ${model.columns.length} columns, and ${model.edges.length} graph edges into AGE`,
  );

  return { model, report };
}
