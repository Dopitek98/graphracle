import { executeTransaction } from "../config/postgresDatabase.js";

const COMMUNITY_GRAPH = "community_graph";

function validateGraphName(graphName) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(graphName)) {
    throw new Error(
      "Graph name must contain only letters, numbers, and underscores",
    );
  }
}

function sqlStringLiteral(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlDollarQuotedString(value) {
  let delimiter = "$cypher$";
  let suffix = 0;
  while (value.includes(delimiter)) {
    delimiter = `$cypher${++suffix}$`;
  }
  return `${delimiter}${value}${delimiter}`;
}

function cypherMap(record) {
  return `{${Object.entries(record)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join(", ")}}`;
}

function parseAgtypeString(value, fieldName) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "string") {
    throw new Error(`Expected ${fieldName} to be an AGE string`);
  }
  return parsed;
}

function parseAgtypeCount(value, fieldName) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Expected ${fieldName} to be a non-negative AGE count`);
  }
  return parsed;
}

async function runCypher(query, graphName, execute) {
  return execute(
    `SELECT * FROM cypher(
      ${sqlStringLiteral(graphName)},
      ${sqlDollarQuotedString(query)}
    ) AS (result agtype)`,
  );
}

export function buildCommunityAssignments(
  communityTables,
  sourceTableIdentities,
) {
  const sourceIdentities = new Set(sourceTableIdentities);
  if (sourceIdentities.size !== sourceTableIdentities.length) {
    throw new Error("Source graph contains duplicate Table identities");
  }

  const seenIdentities = new Set();
  const assignments = [];
  let unmatchedCommunityTables = 0;
  for (const { identity, community } of communityTables) {
    if (typeof identity !== "string" || identity.length === 0) {
      throw new Error("Community Table identity must be a non-empty string");
    }
    if (typeof community !== "string" || community.length === 0) {
      throw new Error(
        `Community assignment for ${identity} must be a non-empty string`,
      );
    }
    if (seenIdentities.has(identity)) {
      throw new Error(`Community graph contains duplicate Table identity: ${identity}`);
    }
    seenIdentities.add(identity);

    if (sourceIdentities.has(identity)) {
      assignments.push({ identity, community });
    } else {
      unmatchedCommunityTables++;
    }
  }

  return { assignments, unmatchedCommunityTables };
}

export async function applyCommunityAssignments() {
  const sourceGraph = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
  validateGraphName(sourceGraph);
  validateGraphName(COMMUNITY_GRAPH);
  if (sourceGraph === COMMUNITY_GRAPH) {
    throw new Error("Source graph and community graph must be different");
  }

  return executeTransaction(async (execute) => {
    for (const graphName of [sourceGraph, COMMUNITY_GRAPH]) {
      const graphExists = await execute(
        "SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1",
        [graphName],
      );
      if (graphExists.rowCount === 0) {
        throw new Error(`AGE graph "${graphName}" does not exist`);
      }
    }

    const communityResult = await execute(
      `SELECT identity, community
       FROM cypher(${sqlStringLiteral(COMMUNITY_GRAPH)}, $$
         MATCH (table:Table)
         RETURN table.identity, table.community
       $$) AS (identity agtype, community agtype)`,
    );
    const communityTables = communityResult.rows.map(
      ({ identity, community }) => ({
        identity: parseAgtypeString(identity, "community Table identity"),
        community: parseAgtypeString(community, "community Table community"),
      }),
    );
    if (communityTables.length === 0) {
      throw new Error(`AGE graph "${COMMUNITY_GRAPH}" has no Table nodes`);
    }

    const sourceResult = await execute(
      `SELECT identity
       FROM cypher(${sqlStringLiteral(sourceGraph)}, $$
         MATCH (table:Table)
         RETURN table.identity
       $$) AS (identity agtype)`,
    );
    const sourceTableIdentities = sourceResult.rows.map(({ identity }) =>
      parseAgtypeString(identity, "source Table identity"),
    );
    if (sourceTableIdentities.length === 0) {
      throw new Error(`AGE graph "${sourceGraph}" has no Table nodes`);
    }

    const { assignments, unmatchedCommunityTables } =
      buildCommunityAssignments(communityTables, sourceTableIdentities);
    if (assignments.length === 0) {
      throw new Error(
        `No Table identities in "${COMMUNITY_GRAPH}" match "${sourceGraph}"`,
      );
    }

    await runCypher(
      "MATCH (table:Table) REMOVE table.community",
      sourceGraph,
      execute,
    );
    await runCypher(
      "MATCH (column:Column) REMOVE column.community",
      sourceGraph,
      execute,
    );

    const rows = assignments.map(cypherMap).join(", ");
    const tablesUpdated = await runCypher(
      `UNWIND [${rows}] AS row
       MATCH (table:Table {identity: row.identity})
       SET table.community = row.community
       RETURN count(table)`,
      sourceGraph,
      execute,
    );
    const columnsUpdated = await runCypher(
      `UNWIND [${rows}] AS row
       MATCH (column:Column {tableIdentity: row.identity})
       SET column.community = row.community
       RETURN count(column)`,
      sourceGraph,
      execute,
    );
    const tableCount = parseAgtypeCount(
      tablesUpdated.rows[0]?.result,
      "updated Table count",
    );
    const columnCount = parseAgtypeCount(
      columnsUpdated.rows[0]?.result,
      "updated Column count",
    );
    if (tableCount !== assignments.length) {
      throw new Error(
        `Expected to update ${assignments.length} Tables, but updated ${tableCount}`,
      );
    }

    return {
      tableCount,
      columnCount,
      communityCount: new Set(assignments.map(({ community }) => community)).size,
      unmatchedCommunityTables,
      unmatchedSourceTables: sourceTableIdentities.length - assignments.length,
    };
  });
}