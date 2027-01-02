import dotenv from "dotenv";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { initializeDatabase, executeQuery, closeDatabase } from "./config/postgresDatabase.js";
import { EDGE_TYPES, GRAPH_NAMES, NODE_TYPES } from "../visual/graphEnums.js";

dotenv.config({ path: fileURLToPath(new URL("./.env", import.meta.url)) });

const graphArgument = process.argv.find((argument) =>
  argument.startsWith("--graph="),
);
const graphName =
  graphArgument?.slice("--graph=".length) ||
  process.env.DB_POSTGRES_GRAPH_NAME ||
  GRAPH_NAMES.ORACLE;
if (!Object.values(GRAPH_NAMES).includes(graphName)) {
  throw new Error(`Unsupported graph "${graphName}"`);
}

const host = "127.0.0.1";
const port = Number(process.env.GRAPH_SERVER_PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("GRAPH_SERVER_PORT must be a valid TCP port");
}

const htmlPath = fileURLToPath(new URL("../visual/indexFromDb.html", import.meta.url));
const graphWorkerPath = fileURLToPath(new URL("../visual/graphWorker.js", import.meta.url));
const staticExplorerFiles = new Map([
  ["/visual/graphEnums.js", ["../visual/graphEnums.js", "text/javascript"]],
  ["/visual/communityDisplay.js", ["../visual/communityDisplay.js", "text/javascript"]],
  ["/visual/indexFromFile.html", ["../visual/indexFromFile.html", "text/html"]],
  ["/src/graphImport.js", ["./graphImport.js", "text/javascript"]],
]);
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

async function readGraphModel(selectedGraph) {
  const graphExists = await executeQuery(
    "SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1",
    [selectedGraph],
  );
  if (graphExists.rowCount === 0) {
    throw new Error(`AGE graph "${selectedGraph}" does not exist`);
  }

  const nodeResults = await executeQuery(
    `SELECT node_labels, props
     FROM cypher(${sqlStringLiteral(selectedGraph)}, $$
       MATCH (n)
       RETURN labels(n), properties(n)
     $$) AS (node_labels agtype, props agtype)`,
  );
  const tables = [];
  const columns = [];
  for (const { node_labels, props } of nodeResults.rows) {
    const labels = parseAgtype(node_labels);
    const properties = parseAgtype(props);
    if (labels.includes(NODE_TYPES.TABLE)) {
      tables.push(properties);
    } else if (labels.includes(NODE_TYPES.COLUMN)) {
      columns.push(properties);
    }
  }

  const edgeResults = await executeQuery(
    `SELECT edge_type, props
     FROM cypher(${sqlStringLiteral(selectedGraph)}, $$
       MATCH ()-[r]->()
       RETURN type(r), properties(r)
     $$) AS (edge_type agtype, props agtype)`,
  );
  const availableEdgeTypes = new Set(Object.values(EDGE_TYPES));
  const edges = edgeResults.rows.flatMap(({ edge_type, props }) => {
    const type = parseAgtype(edge_type);
    return availableEdgeTypes.has(type)
      ? [{ ...parseAgtype(props), type }]
      : [];
  });
  let schema = tables[0]?.schema || columns[0]?.schema || selectedGraph;
  if (selectedGraph === GRAPH_NAMES.COMMUNITY) {
    const schemas = new Set(tables.map((table) => table.schema).filter(Boolean));
    schema = schemas.size > 1 ? "Multiple schemas" : schemas.values().next().value || selectedGraph;
  }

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
      const url = new URL(request.url, "http://localhost");
      const selectedGraph = url.searchParams.get("graph") || graphName;
      if (!Object.values(GRAPH_NAMES).includes(selectedGraph)) {
        sendJson(response, 400, { error: `Unsupported graph "${selectedGraph}"` });
        return;
      }
      sendJson(response, 200, {
        graph: selectedGraph,
        model: await readGraphModel(selectedGraph),
      });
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

    if (request.method === "GET" && staticExplorerFiles.has(pathname)) {
      const [path, contentType] = staticExplorerFiles.get(pathname);
      const content = await readFile(new URL(path, import.meta.url));
      response.writeHead(200, {
        "content-type": `${contentType}; charset=utf-8`,
        "cache-control": "no-store",
      });
      response.end(content);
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
