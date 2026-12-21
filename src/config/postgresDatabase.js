import dotenv from "dotenv";
import pg from "pg";

dotenv.config();

const { Pool } = pg;
const initializedClients = new WeakSet();
let pool;

async function configureAgeClient(client) {
  if (initializedClients.has(client)) {
    return;
  }

  await client.query("LOAD 'age'");
  await client.query('SET search_path = ag_catalog, "$user", public');
  initializedClients.add(client);
}

async function initializeDatabase() {
  const connectString = process.env.DB_POSTGRES_CONNECT_STRING;
  const user = process.env.DB_POSTGRES_USER;
  const password = process.env.DB_POSTGRES_PASSWORD;

  if (!connectString || !user || !password) {
    throw new Error(
      "DB_POSTGRES_CONNECT_STRING, DB_POSTGRES_USER, and DB_POSTGRES_PASSWORD must be configured",
    );
  }

  const connectionUrl = new URL(`postgresql://${connectString}`);
  const database = decodeURIComponent(connectionUrl.pathname.slice(1));

  if (!connectionUrl.hostname || !database) {
    throw new Error(
      "DB_POSTGRES_CONNECT_STRING must use the host:port/database format",
    );
  }

  const newPool = new Pool({
    host: connectionUrl.hostname,
    port: connectionUrl.port ? Number(connectionUrl.port) : 5432,
    database,
    user,
    password,
    max: 10,
  });

  let client;
  try {
    client = await newPool.connect();
    await client.query("CREATE EXTENSION IF NOT EXISTS age");
    await configureAgeClient(client);
  } catch (error) {
    if (client) {
      client.release();
      client = undefined;
    }
    await newPool.end();
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }

  pool = newPool;
  console.log("PostgreSQL AGE connection pool initialized");
}

async function executeQuery(sql, binds = []) {
  if (!pool) {
    throw new Error("PostgreSQL AGE database has not been initialized");
  }

  const client = await pool.connect();
  try {
    await configureAgeClient(client);
    return await client.query(sql, binds);
  } finally {
    client.release();
  }
}

async function executeTransaction(callback) {
  if (!pool) {
    throw new Error("PostgreSQL AGE database has not been initialized");
  }
  if (typeof callback !== "function") {
    throw new TypeError("Transaction callback must be a function");
  }

  const client = await pool.connect();
  try {
    await configureAgeClient(client);
    await client.query("BEGIN");
    const result = await callback((sql, binds = []) => client.query(sql, binds));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      error.message += ` (rollback failed: ${rollbackError.message})`;
    }
    throw error;
  } finally {
    client.release();
  }
}

function cypherLiteral(value) {
  return JSON.stringify(value);
}

function cypherMap(record) {
  return `{${Object.entries(record)
    .map(([key, value]) => `${key}: ${cypherLiteral(value)}`)
    .join(", ")}}`;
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

async function runCypher(client, graphName, query) {
  await client.query(
    `SELECT * FROM cypher(${sqlStringLiteral(graphName)}, ${sqlDollarQuotedString(query)}) AS (result agtype)`,
  );
}

async function importGraph(model, graphName = "oracle_graph") {
  if (!pool) {
    throw new Error("PostgreSQL AGE database has not been initialized");
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(graphName)) {
    throw new Error("Graph name must contain only letters, numbers, and underscores");
  }

  const client = await pool.connect();
  try {
    await configureAgeClient(client);
    await client.query("BEGIN");

    const graphExists = await client.query(
      "SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1",
      [graphName],
    );
    if (graphExists.rowCount === 0) {
      await client.query("SELECT ag_catalog.create_graph($1)", [graphName]);
    }

    const schema = cypherLiteral(model.schema);
    const edgeIdentities = model.edges.map((edge) => edge.identity);
    const nodeIdentities = [
      ...model.tables.map((node) => node.identity),
      ...model.columns.map((node) => node.identity),
    ];

    await runCypher(
      client,
      graphName,
      `MATCH ()-[r]->() WHERE r.sourceSchema = ${schema} AND NOT (r.identity IN [${edgeIdentities.map(cypherLiteral).join(", ")}]) DELETE r`,
    );
    await runCypher(
      client,
      graphName,
      `MATCH (n) WHERE n.schema = ${schema} AND NOT (n.identity IN [${nodeIdentities.map(cypherLiteral).join(", ")}]) DETACH DELETE n`,
    );

    for (const [label, nodes] of [
      ["Table", model.tables],
      ["Column", model.columns],
    ]) {
      const rows = nodes.map((node) => cypherMap(node));
      if (rows.length > 0) {
        await runCypher(
          client,
          graphName,
          `UNWIND [${rows.join(", ")}] AS row MERGE (n:${label} {identity: row.identity}) SET n = row`,
        );
      }
    }

    for (const type of ["column", "foreign_key"]) {
      const edges = model.edges.filter((edge) => edge.type === type);
      if (edges.length > 0) {
        const rows = edges.map((edge) =>
          cypherMap({
            identity: edge.identity,
            source: edge.source,
            target: edge.target,
            sourceSchema: edge.sourceSchema,
            value: edge.value,
            ...(edge.constraintIdentity
              ? { constraintIdentity: edge.constraintIdentity }
              : {}),
          }),
        );
        await runCypher(
          client,
          graphName,
          `UNWIND [${rows.join(", ")}] AS row MATCH (source {identity: row.source}), (target {identity: row.target}) MERGE (source)-[r:${type} {identity: row.identity}]->(target) SET r = row`,
        );
      }
    }

    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      error.message += ` (rollback failed: ${rollbackError.message})`;
    }
    throw error;
  } finally {
    client.release();
  }
}

async function replaceEdges(
  { schema, type, edges },
  graphName = "oracle_graph",
) {
  if (!pool) {
    throw new Error("PostgreSQL AGE database has not been initialized");
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(graphName)) {
    throw new Error("Graph name must contain only letters, numbers, and underscores");
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(type)) {
    throw new Error("Edge type must contain only letters, numbers, and underscores");
  }

  const client = await pool.connect();
  try {
    await configureAgeClient(client);
    await client.query("BEGIN");

    const graphExists = await client.query(
      "SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1",
      [graphName],
    );
    if (graphExists.rowCount === 0) {
      throw new Error(`Graph ${graphName} does not exist; run the first stage import first`);
    }

    await runCypher(
      client,
      graphName,
      `MATCH ()-[r:${type}]->() WHERE r.sourceSchema = ${cypherLiteral(schema)} AND NOT (r.identity IN [${edges.map((edge) => cypherLiteral(edge.identity)).join(", ")}]) DELETE r`,
    );

    if (edges.length > 0) {
      const rows = edges.map((edge) =>
        cypherMap({
          identity: edge.identity,
          source: edge.source,
          target: edge.target,
          sourceSchema: edge.sourceSchema,
          value: edge.value,
          ...(edge.weight === undefined ? {} : { weight: edge.weight }),
          ...(edge.matches === undefined ? {} : { matches: edge.matches }),
          ...(edge.sampleSize === undefined ? {} : { sampleSize: edge.sampleSize }),
        }),
      );
      await runCypher(
        client,
        graphName,
        `UNWIND [${rows.join(", ")}] AS row MATCH (source {identity: row.source}), (target {identity: row.target}) MERGE (source)-[r:${type} {identity: row.identity}]->(target) SET r = row`,
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      error.message += ` (rollback failed: ${rollbackError.message})`;
    }
    throw error;
  } finally {
    client.release();
  }
}

async function closeDatabase() {
  if (pool) {
    const currentPool = pool;
    pool = undefined;
    await currentPool.end();
  }
}

export {
  initializeDatabase,
  executeQuery,
  executeTransaction,
  importGraph,
  replaceEdges,
  closeDatabase,
};
