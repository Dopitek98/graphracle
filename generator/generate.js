import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildSyntheticSchema } from "./buildSchema.js";

async function main() {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log("Usage: node generator/generate.js [--dry-run]\nUse --dry-run to preview counts without connecting to Apache AGE.");
    return;
  }

  const model = buildSyntheticSchema();
  const foreignKeys = new Set(model.edges
    .filter(({ type }) => type === "foreign_key")
    .map(({ constraintIdentity }) => constraintIdentity)).size;
  const summary = `${model.tables.length} tables, ${model.columns.length} columns, ${foreignKeys} foreign keys`;
  if (values["dry-run"]) {
    console.log(`Dry run: ${model.schema} would generate ${summary}. No database connection made.`);
    return;
  }

  loadEnvFile(fileURLToPath(new URL("../src/.env", import.meta.url)));
  const graphName = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(graphName)) {
    throw new Error("DB_POSTGRES_GRAPH_NAME must contain only letters, numbers, and underscores");
  }
  const { initializeDatabase, importGraph, closeDatabase } = await import("../src/config/postgresDatabase.js");
  try {
    await initializeDatabase();
    await importGraph(model, graphName);
    console.log(`Seeded ${model.schema} in Apache AGE graph ${graphName}: ${summary}.`);
  } finally {
    await closeDatabase();
  }
}

try {
  await main();
} catch (error) {
  console.error(`Schema generator failed: ${error.message}`);
  process.exitCode = 1;
}
