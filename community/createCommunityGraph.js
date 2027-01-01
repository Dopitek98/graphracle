import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import {
  closeDatabase,
  executeTransaction,
  initializeDatabase,
} from "../src/config/postgresDatabase.js";

dotenv.config({
  path: fileURLToPath(new URL("../src/.env", import.meta.url)),
});

const SOURCE_GRAPH = "oracle_graph";
const COMMUNITY_GRAPH = "community_graph";
const EDGE_WEIGHTS = {
  foreign_key: 3,
  weak_indirect_match: 1,
  average_indirect_match: 1.5,
  certain_indirect_match: 2,
};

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

function cypherLiteral(value) {
  return JSON.stringify(value);
}

function cypherMap(record) {
  return `{${Object.entries(record)
    .map(([key, value]) => `${key}: ${cypherLiteral(value)}`)
    .join(", ")}}`;
}

function parseAgtype(value, fieldName) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (parsed === null || typeof parsed !== "object") {
    throw new Error(`Expected ${fieldName} to be an AGE object`);
  }
  return parsed;
}

function parseAgtypeString(value, fieldName) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "string") {
    throw new Error(`Expected ${fieldName} to be an AGE string`);
  }
  return parsed;
}

export function aggregateRelatedEdges(edges) {
  const weightsByPair = new Map();
  for (const edge of edges) {
    const weight = EDGE_WEIGHTS[edge.type];
    if (weight === undefined) {
      throw new Error(`Unsupported relationship type: ${edge.type}`);
    }
    if (edge.source === edge.target) {
      continue;
    }

    const pairKey = JSON.stringify([edge.source, edge.target]);
    const aggregate = weightsByPair.get(pairKey) ?? {
      source: edge.source,
      target: edge.target,
      sourceSchema: edge.sourceSchema,
      weight: 0,
    };
    aggregate.weight += weight;
    weightsByPair.set(pairKey, aggregate);
  }

  return [...weightsByPair.values()]
    .map((edge) => ({
      ...edge,
      identity: JSON.stringify(["related", edge.source, edge.target]),
      value: edge.weight,
    }))
    .sort(
      (left, right) =>
        left.source.localeCompare(right.source) ||
        left.target.localeCompare(right.target),
    );
}

async function runCypher(query, graphName, execute) {
  const sql = `SELECT * FROM cypher(
    ${sqlStringLiteral(graphName)},
    ${sqlDollarQuotedString(query)}
  ) AS (result agtype)`;
  return execute(sql);
}

async function readTableNodes(graphName, execute) {
  const result = await execute(
    `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH (table:Table) RETURN properties(table)$$) AS (props agtype)`,
  );
  return result.rows.map(({ props }) => parseAgtype(props, "table properties"));
}

async function readTableEdges(graphName, execute) {
  const edges = [];
  for (const type of Object.keys(EDGE_WEIGHTS)) {
    const result = await execute(
      `SELECT source_identity, target_identity, source_schema
       FROM cypher(${sqlStringLiteral(graphName)}, $$
         MATCH (source:Table)-[:column]->(:Column)-[r:${type}]->(:Column)<-[:column]-(target:Table)
         RETURN source.identity AS source_identity,
                target.identity AS target_identity,
                source.schema AS source_schema
       $$) AS (
         source_identity agtype,
         target_identity agtype,
         source_schema agtype
       )`,
    );
    edges.push(
      ...result.rows.map((row) => ({
        type,
        source: parseAgtypeString(row.source_identity, "source identity"),
        target: parseAgtypeString(row.target_identity, "target identity"),
        sourceSchema: parseAgtypeString(row.source_schema, "source schema"),
      })),
    );
  }
  return edges;
}

export async function createCommunityGraph() {
  validateGraphName(SOURCE_GRAPH);
  validateGraphName(COMMUNITY_GRAPH);
  if (SOURCE_GRAPH === COMMUNITY_GRAPH) {
    throw new Error("Source graph and community graph must be different");
  }

  await executeTransaction(async (execute) => {
    const sourceExists = await execute(
      "SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1",
      [SOURCE_GRAPH],
    );
    if (sourceExists.rowCount === 0) {
      throw new Error(`Source AGE graph "${SOURCE_GRAPH}" does not exist`);
    }

    const tables = await readTableNodes(SOURCE_GRAPH, execute);
    if (tables.length === 0) {
      throw new Error(`Source AGE graph "${SOURCE_GRAPH}" has no Table nodes`);
    }
    const edges = await readTableEdges(SOURCE_GRAPH, execute);
    const relatedEdges = aggregateRelatedEdges(edges);

    const communityExists = await execute(
      "SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1",
      [COMMUNITY_GRAPH],
    );
    if (communityExists.rowCount === 0) {
      const communitySchemaExists = await execute(
        "SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1",
        [COMMUNITY_GRAPH],
      );
      if (communitySchemaExists.rowCount > 0) {
        await execute('DROP SCHEMA "community_graph"');
      }
      await execute("SELECT ag_catalog.create_graph($1)", [COMMUNITY_GRAPH]);
    }

    await runCypher("MATCH (node) DETACH DELETE node", COMMUNITY_GRAPH, execute);

    const tableRows = tables
      .sort((left, right) => left.identity.localeCompare(right.identity))
      .map(cypherMap);
    await runCypher(
      `UNWIND [${tableRows.join(", ")}] AS row
       MERGE (table:Table {identity: row.identity})
       SET table = row`,
      COMMUNITY_GRAPH,
      execute,
    );

    if (relatedEdges.length > 0) {
      const edgeRows = relatedEdges.map((edge) =>
        cypherMap({
          identity: edge.identity,
          source: edge.source,
          target: edge.target,
          sourceSchema: edge.sourceSchema,
          value: edge.value,
          weight: edge.weight,
        }),
      );
      await runCypher(
        `UNWIND [${edgeRows.join(", ")}] AS row
         MATCH (source:Table {identity: row.source}),
               (target:Table {identity: row.target})
         MERGE (source)-[related:related {identity: row.identity}]->(target)
         SET related = row`,
        COMMUNITY_GRAPH,
        execute,
      );
    }

    console.log(
      `Created ${COMMUNITY_GRAPH} from ${SOURCE_GRAPH}: ${tables.length} tables, ${relatedEdges.length} related edges`,
    );
  });
}

async function main() {
  let initialized = false;
  try {
    await initializeDatabase();
    initialized = true;
    await createCommunityGraph();
  } catch (error) {
    console.error("Failed to create community graph:", error);
    process.exitCode = 1;
  } finally {
    if (initialized) {
      try {
        await closeDatabase();
      } catch (error) {
        console.error("Failed to close PostgreSQL AGE connection:", error);
        process.exitCode = 1;
      }
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
