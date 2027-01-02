import dotenv from "dotenv";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { assignCommunities, validateResolution } from "./leidenCommunities.js";
import {
  closeDatabase,
  executeTransaction,
  initializeDatabase,
} from "../src/config/postgresDatabase.js";

dotenv.config({
  path: fileURLToPath(new URL("../src/.env", import.meta.url)),
});

const SOURCE_GRAPH = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
const COMMUNITY_GRAPH = "community_graph";
const EDGE_WEIGHTS = new Map([
  ["foreign_key", 3],
  ["weak_indirect_match", 1],
  ["average_indirect_match", 1.5],
  ["certain_indirect_match", 2],
  ["related", 1],
]);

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

function relationshipWeight(edge) {
  const fallback = EDGE_WEIGHTS.get(edge.type);
  if (fallback === undefined) {
    throw new Error(`Unsupported relationship type: ${edge.type}`);
  }
  const value = edge.value ?? edge.weight ?? fallback;
  const weight = typeof value === "string" && value.trim() ? Number(value) : value;
  if (!Number.isFinite(weight) || weight < 0) {
    throw new Error(`Invalid relationship weight for ${edge.type}: ${value}`);
  }
  return weight;
}

export function aggregateRelatedEdges(edges) {
  const weightsByPair = new Map();
  for (const edge of edges) {
    const weight = relationshipWeight(edge);
    if (edge.source === edge.target) continue;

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

export function projectClusteringEdges(edges) {
  const keyedEdges = Map.groupBy(
    edges.filter((edge) => edge.relationshipKey !== undefined),
    (edge) => edge.relationshipKey,
  );
  return edges.map((edge) => {
    const pair = keyedEdges.get(edge.relationshipKey);
    const mirrored = pair?.length === 2 &&
      pair[0].fromColumn === pair[1].toColumn &&
      pair[0].toColumn === pair[1].fromColumn;
    // One imported relationship is often stored twice, once in each direction.
    return {
      source: edge.source,
      target: edge.target,
      value: relationshipWeight(edge) / (mirrored ? 2 : 1),
    };
  });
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
  for (const type of EDGE_WEIGHTS.keys()) {
    const pattern = type === "related"
      ? "(source:Table)-[r:related]->(target:Table)"
      : `(source:Table)-[:column]->(:Column)-[r:${type}]->(:Column)<-[:column]-(target:Table)`;
    const result = await execute(
      `SELECT source_identity, target_identity, source_schema, props
       FROM cypher(${sqlStringLiteral(graphName)}, $$
         MATCH ${pattern}
         RETURN source.identity, target.identity, source.schema, properties(r)
       $$) AS (
         source_identity agtype,
         target_identity agtype,
         source_schema agtype,
         props agtype
       )`,
    );
    for (const row of result.rows) {
      const { value, weight, source: fromColumn, target: toColumn, constraintIdentity } =
        parseAgtype(row.props, "relationship properties");
      const relationshipKey = type !== "related" && fromColumn && toColumn
        ? JSON.stringify([type, constraintIdentity, ...[fromColumn, toColumn].sort()])
        : undefined;
      edges.push({
        relationshipKey,
        fromColumn,
        toColumn,
        type,
        source: parseAgtypeString(row.source_identity, "source identity"),
        target: parseAgtypeString(row.target_identity, "target identity"),
        sourceSchema: row.source_schema === null
          ? graphName
          : parseAgtypeString(row.source_schema, "source schema"),
        value,
        weight,
      });
    }
  }
  return edges;
}

export async function createCommunityGraph({ resolution = 1 } = {}) {
  validateResolution(resolution);
  validateGraphName(SOURCE_GRAPH);
  validateGraphName(COMMUNITY_GRAPH);
  if (SOURCE_GRAPH === COMMUNITY_GRAPH) {
    throw new Error("Source graph and community graph must be different");
  }

  return executeTransaction(async (execute) => {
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
    const memberships = assignCommunities(tables, projectClusteringEdges(edges), resolution);
    const assignedTables = tables
      .map((table) => ({ ...table, community: memberships.get(table.identity) }))
      .sort((left, right) => left.identity.localeCompare(right.identity));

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

    const tableRows = assignedTables.map(cypherMap);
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

    const schemas = new Set(assignedTables.map(({ schema }) => schema).filter(Boolean));
    return {
      schema: schemas.size > 1 ? "Multiple schemas" : schemas.values().next().value || COMMUNITY_GRAPH,
      tables: assignedTables,
      columns: [],
      edges: relatedEdges.map((edge) => ({ ...edge, type: "related" })),
    };
  });
}

async function main() {
  let initialized = false;
  try {
    const { values } = parseArgs({
      options: {
        resolution: { type: "string" },
        output: { type: "string" },
      },
    });
    const resolution = Number(values.resolution ?? process.env.COMMUNITY_RESOLUTION ?? 1);
    validateResolution(resolution);
    await initializeDatabase();
    initialized = true;
    const model = await createCommunityGraph({ resolution });
    const count = new Set(model.tables.map((table) => table.community)).size;
    console.log(
      `Created ${COMMUNITY_GRAPH} from ${SOURCE_GRAPH}: ${model.tables.length} tables, ${model.edges.length} related edges, ${count} Leiden communities (resolution ${resolution})`,
    );
    if (values.output) {
      await writeFile(values.output, JSON.stringify({ graph: COMMUNITY_GRAPH, model }, null, 2) + "\n");
      console.log(`Exported the community graph to ${values.output}`);
    }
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
