import dotenv from "dotenv";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { initializeDatabase, executeQuery, closeDatabase } from "./config/postgresDatabase.js";

dotenv.config({ path: fileURLToPath(new URL("./.env", import.meta.url)) });

const graphName = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(graphName)) {
  throw new Error("DB_POSTGRES_GRAPH_NAME must contain only letters, numbers, and underscores");
}

const host = "127.0.0.1";
const port = Number(process.env.GRAPH_SERVER_PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("GRAPH_SERVER_PORT must be a valid TCP port");
}

const htmlPath = fileURLToPath(new URL("../visual/indexFromDb.html", import.meta.url));
const graphWorkerPath = fileURLToPath(new URL("../visual/graphWorker.js", import.meta.url));
const cytoscapePath = fileURLToPath(
  new URL("../node_modules/cytoscape/dist/cytoscape.min.js", import.meta.url),
);

function parseAgtype(value) {
  if (typeof value !== "string") return value;
  return JSON.parse(value);
}

function sqlStringLiteral(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

async function readGraphModel() {
  const graphExists = await executeQuery(
    "SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1",
    [graphName],
  );
  if (graphExists.rowCount === 0) {
    throw new Error(`AGE graph "${graphName}" does not exist`);
  }

  const [
    tableRows,
    columnRows,
    columnEdgeRows,
    foreignKeyRows,
    certainIndirectMatchRows,
    averageIndirectMatchRows,
    weakIndirectMatchRows,
  ] = await Promise.all([
    executeQuery(
      `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH (n:Table) RETURN properties(n)$$) AS (props agtype)`,
    ),
    executeQuery(
      `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH (n:Column) RETURN properties(n)$$) AS (props agtype)`,
    ),
    executeQuery(
      `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH ()-[r:column]->() RETURN properties(r)$$) AS (props agtype)`,
    ),
    executeQuery(
      `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH ()-[r:foreign_key]->() RETURN properties(r)$$) AS (props agtype)`,
    ),
    executeQuery(
      `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH ()-[r:certain_indirect_match]->() RETURN properties(r)$$) AS (props agtype)`,
    ),
    executeQuery(
      `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH ()-[r:average_indirect_match]->() RETURN properties(r)$$) AS (props agtype)`,
    ),
    executeQuery(
      `SELECT props FROM cypher(${sqlStringLiteral(graphName)}, $$MATCH ()-[r:weak_indirect_match]->() RETURN properties(r)$$) AS (props agtype)`,
    ),
  ]);
  const tables = tableRows.rows.map(({ props }) => parseAgtype(props));
  const columns = columnRows.rows.map(({ props }) => parseAgtype(props));
  const edges = [
    ...columnEdgeRows.rows.map(({ props }) => ({
      ...parseAgtype(props),
      type: "column",
    })),
    ...foreignKeyRows.rows.map(({ props }) => ({
      ...parseAgtype(props),
      type: "foreign_key",
    })),
    ...certainIndirectMatchRows.rows.map(({ props }) => ({
      ...parseAgtype(props),
      type: "certain_indirect_match",
    })),
    ...averageIndirectMatchRows.rows.map(({ props }) => ({
      ...parseAgtype(props),
      type: "average_indirect_match",
    })),
    ...weakIndirectMatchRows.rows.map(({ props }) => ({
      ...parseAgtype(props),
      type: "weak_indirect_match",
    })),
  ];
  const schema = tables[0]?.schema || columns[0]?.schema || "HR";

  return { schema, tables, columns, edges };
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  try {
    if (request.method === "GET" && pathname === "/api/graph") {
      sendJson(response, 200, { graph: graphName, model: await readGraphModel() });
      return;
    }

    if (request.method === "GET" && (pathname === "/" || pathname === "/visual/indexFromDb.html")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(await readFile(htmlPath));
      return;
    }

    if (request.method === "GET" && pathname === "/visual/graphWorker.js") {
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(await readFile(graphWorkerPath));
      return;
    }

    if (
      request.method === "GET" &&
      pathname === "/node_modules/cytoscape/dist/cytoscape.min.js"
    ) {
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "public, max-age=3600",
      });
      response.end(await readFile(cytoscapePath));
      return;
    }

    sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    console.error("Graph server request failed:", error);
    sendJson(response, 500, { error: "Could not load graph data from PostgreSQL AGE" });
  }
});

await initializeDatabase();
server.listen(port, host, () => {
  console.log(`Graphracle graph explorer listening at http://${host}:${port}`);
});

async function shutdown() {
  server.close(async (error) => {
    try {
      await closeDatabase();
    } catch (closeError) {
      console.error("Failed to close PostgreSQL AGE connection:", closeError);
      process.exitCode = 1;
    }
    if (error) {
      console.error("Failed to close graph server:", error);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
