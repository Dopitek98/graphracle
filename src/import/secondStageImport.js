import { replaceEdges } from "../config/postgresAgeDatabase.js";
import { BatchQueryManager } from "../util/batchQueryManager.js";
import { getTableNames } from "../util/importUtils.js";
import { oracleTypeConversions } from "../converter/oraclePossibleConversions.js";

function parseSampleSize(value) {
  const normalizedValue = value?.trim().replace(/;$/, "").trim();
  const sampleSize = Number(normalizedValue ?? 5);
  if (!Number.isSafeInteger(sampleSize) || sampleSize < 1) {
    throw new Error("SAMPLE_SIZE must be a positive integer");
  }
  return sampleSize;
}

const SAMPLE_SIZE = parseSampleSize(process.env.SAMPLE_SIZE);
const INDIRECT_MATCH_TYPES = [
  {
    matches: 5,
    type: "certain_indirect_match",
    weight: process.env.CERTAIN_INDIRECT_MATCH || 2.0,
  },
  {
    matches: 4,
    type: "average_indirect_match",
    weight: process.env.AVERAGE_INDIRECT_MATCH || 2.5,
  },
  {
    matches: 3,
    type: "weak_indirect_match",
    weight: process.env.WEAK_INDIRECT_MATCH || 2.7,
  },
];
const CONCURRENCY_LIMIT = 10;
const TIME_LIMIT_MINUTES = 60;
const PROGRESS_INTERVAL_SECONDS = 5;

const characterTypes = new Set(["CHAR", "VARCHAR2", "NCHAR", "NVARCHAR2"]);
const nationalCharacterTypes = new Set(["NCHAR", "NVARCHAR2"]);
const intervalTypes = new Set([
  "INTERVAL YEAR TO MONTH",
  "INTERVAL DAY TO SECOND",
]);
// Binary identifiers cannot be fetched and compared as plain values.
const unsupportedTypes = new Set(["RAW", "ROWID", "UROWID"]);

function quoteIdentifier(name) {
  return `"${name.replace(/"/g, '""')}"`;
}

// ALL_TAB_COLUMNS reports e.g. TIMESTAMP(6) WITH TIME ZONE or INTERVAL DAY(2) TO SECOND(6)
function normalizeDataType(dataType) {
  return dataType.replace(/\(\d+(,\s*\d+)?\)/g, "").trim();
}

function isComparableType(type) {
  return (
    Object.hasOwn(oracleTypeConversions, type) && !unsupportedTypes.has(type)
  );
}

function canCompare(sourceType, targetType) {
  if (!oracleTypeConversions[sourceType]?.includes(targetType)) {
    return false;
  }
  // Intervals can only be compared with the same interval type or character values
  if (intervalTypes.has(sourceType) || intervalTypes.has(targetType)) {
    return (
      sourceType === targetType ||
      characterTypes.has(sourceType) ||
      characterTypes.has(targetType)
    );
  }
  return true;
}

function castExpression(bindIndex, targetType) {
  if (nationalCharacterTypes.has(targetType)) {
    return `CAST(:${bindIndex} AS NVARCHAR2(2000))`;
  }
  if (characterTypes.has(targetType)) {
    return `CAST(:${bindIndex} AS VARCHAR2(4000))`;
  }
  const castType = targetType === "FLOAT" ? "NUMBER" : targetType;
  return `CAST(:${bindIndex} AS ${castType} DEFAULT NULL ON CONVERSION ERROR)`;
}

async function runBatch(items, stats, { failOnError = true } = {}) {
  if (items.length === 0) {
    return [];
  }

  const manager = new BatchQueryManager(
    CONCURRENCY_LIMIT,
    TIME_LIMIT_MINUTES,
    PROGRESS_INTERVAL_SECONDS,
  );
  for (const { sql, binds, id } of items) {
    manager.addQuery(sql, id, binds);
  }
  await manager.executeAll();

  stats.databaseQueries += manager.queries.reduce(
    (sum, query) => sum + query.attempts,
    0,
  );
  console.log(`📊 Oracle queries executed so far: ${stats.databaseQueries}`);

  const failedQueries = manager.queries.filter(
    (query) => query.status !== "completed",
  );
  if (failedQueries.length > 0) {
    const details = failedQueries.map(
      (query) =>
        `${query.queryId} (${query.status}): ${query.error?.message || "no result"}`,
    );
    if (failOnError) {
      throw new Error(
        `Oracle query batch did not complete successfully: ${details.join("; ")}`,
      );
    }
    console.warn(
      `⚠️ ${failedQueries.length} queries failed and were skipped:\n  ${details.slice(0, 5).join("\n  ")}`,
    );
  }

  return manager.queries;
}

function columnPairKey(tableA, columnA, tableB, columnB) {
  return JSON.stringify([tableA, columnA, tableB, columnB]);
}

export function classifyIndirectMatch(matches) {
  return INDIRECT_MATCH_TYPES.find(
    (matchType) => matchType.matches === matches,
  );
}

export async function secondStageImport(schemaName = "HR") {
  const schema = schemaName.toUpperCase();
  const stats = { databaseQueries: 0 };

  const tablesResult = await getTableNames(schema);
  stats.databaseQueries++;
  const tableNames = tablesResult.rows.map((row) => row.TABLE_NAME);
  console.log(
    `\n📋 Found ${tableNames.length} tables in ${schema} schema for indirect match detection`,
  );

  // Phase 1: columns of every table and the existing foreign key column pairs
  const metadataQueries = tableNames.map((tableName, index) => ({
    id: `C${index + 1}`,
    sql: `
SELECT column_name, data_type
FROM all_tab_columns
WHERE owner = :1
  AND table_name = :2
ORDER BY column_id`,
    binds: [schema, tableName],
  }));
  metadataQueries.push({
    id: "FK",
    sql: `
SELECT c.table_name, cc.column_name, r.table_name AS ref_table_name, rc.column_name AS ref_column_name
FROM all_constraints c
JOIN all_cons_columns cc
  ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name
JOIN all_constraints r
  ON r.owner = c.r_owner AND r.constraint_name = c.r_constraint_name
JOIN all_cons_columns rc
  ON rc.owner = r.owner AND rc.constraint_name = r.constraint_name AND rc.position = cc.position
WHERE c.constraint_type = 'R'
  AND c.owner = :1`,
    binds: [schema],
  });

  const metadataResults = await runBatch(metadataQueries, stats);

  const columns = [];
  const foreignKeyPairs = new Set();
  for (const query of metadataResults) {
    if (query.queryId === "FK") {
      for (const row of query.result.rows) {
        foreignKeyPairs.add(
          columnPairKey(
            row.TABLE_NAME,
            row.COLUMN_NAME,
            row.REF_TABLE_NAME,
            row.REF_COLUMN_NAME,
          ),
        );
        foreignKeyPairs.add(
          columnPairKey(
            row.REF_TABLE_NAME,
            row.REF_COLUMN_NAME,
            row.TABLE_NAME,
            row.COLUMN_NAME,
          ),
        );
      }
      continue;
    }

    const tableName = tableNames[Number(query.queryId.slice(1)) - 1];
    for (const row of query.result.rows) {
      const type = normalizeDataType(row.DATA_TYPE);
      if (isComparableType(type)) {
        columns.push({ tableName, columnName: row.COLUMN_NAME, type });
      }
    }
  }
  console.log(`🔎 ${columns.length} columns with comparable data types`);

  // Phase 2: up to SAMPLE_SIZE distinct values of each column
  const sampleResults = await runBatch(
    columns.map((column, index) => {
      const quotedColumn = quoteIdentifier(column.columnName);
      const valueExpression = intervalTypes.has(column.type)
        ? `TO_CHAR(${quotedColumn})`
        : quotedColumn;
      return {
        id: `S${index + 1}`,
        sql: `
SELECT VAL
FROM (
  SELECT DISTINCT ${valueExpression} AS VAL
  FROM ${quoteIdentifier(schema)}.${quoteIdentifier(column.tableName)}
  WHERE ${quotedColumn} IS NOT NULL
)
WHERE ROWNUM <= :1`,
        binds: [SAMPLE_SIZE],
      };
    }),
    stats,
  );
  sampleResults.forEach((query, index) => {
    columns[index].samples = query.result.rows.map((row) => row.VAL);
  });

  // Phase 3: check which sampled values of a column appear in columns of other tables
  const comparisons = [];
  for (const source of columns) {
    if (source.samples.length < SAMPLE_SIZE) {
      continue;
    }
    for (const target of columns) {
      if (
        source.tableName === target.tableName ||
        !canCompare(source.type, target.type) ||
        foreignKeyPairs.has(
          columnPairKey(
            source.tableName,
            source.columnName,
            target.tableName,
            target.columnName,
          ),
        )
      ) {
        continue;
      }
      const quotedTarget = quoteIdentifier(target.columnName);
      const casts = source.samples
        .map((_, index) => castExpression(index + 1, target.type))
        .join(", ");
      comparisons.push({
        id: `M${comparisons.length + 1}`,
        sql: `
SELECT COUNT(*) AS MATCHES
FROM (
  SELECT DISTINCT ${quotedTarget}
  FROM ${quoteIdentifier(schema)}.${quoteIdentifier(target.tableName)}
  WHERE ${quotedTarget} IN (${casts})
)`,
        binds: source.samples,
        source,
        target,
      });
    }
  }
  console.log(`🔗 ${comparisons.length} column pairs to compare`);

  const comparisonResults = await runBatch(comparisons, stats, {
    failOnError: false,
  });

  const columnIdentity = ({ tableName, columnName }) =>
    JSON.stringify(["Column", schema, tableName, columnName]);
  const edgesByIdentity = new Map();
  const indirectMatches = [];
  comparisonResults.forEach((query, index) => {
    const matches = query.result?.rows?.[0]?.MATCHES ?? 0;
    const matchType = classifyIndirectMatch(matches);
    if (!matchType) {
      return;
    }
    const { source, target } = comparisons[index];
    indirectMatches.push({
      source,
      target,
      matches,
      type: matchType.type,
      weight: matchType.weight,
    });
    console.log(
      `🔑 ${source.tableName}.${source.columnName} -> ${target.tableName}.${target.columnName} (${matches}/${source.samples.length} values match)`,
    );

    const sourceIdentity = columnIdentity(source);
    const targetIdentity = columnIdentity(target);
    for (const [from, to] of [
      [sourceIdentity, targetIdentity],
      [targetIdentity, sourceIdentity],
    ]) {
      const identity = JSON.stringify([matchType.type, from, to]);
      edgesByIdentity.set(identity, {
        type: matchType.type,
        identity,
        source: from,
        target: to,
        sourceSchema: schema,
        value: matchType.weight,
        weight: matchType.weight,
        matches,
        sampleSize: SAMPLE_SIZE,
      });
    }
  });

  const edges = [...edgesByIdentity.values()];
  const graphName = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
  await Promise.all(
    INDIRECT_MATCH_TYPES.map(({ type }) =>
      replaceEdges(
        { schema, type, edges: edges.filter((edge) => edge.type === type) },
        graphName,
      ),
    ),
  );
  await replaceEdges({ schema, type: "indirect_key", edges: [] }, graphName);

  console.log(
    `✅ Imported ${indirectMatches.length} indirect match relations (${edges.length} graph edges) into AGE`,
  );
  console.log(`📊 Total Oracle queries executed: ${stats.databaseQueries}`);

  return { indirectMatches, edges, databaseQueries: stats.databaseQueries };
}
