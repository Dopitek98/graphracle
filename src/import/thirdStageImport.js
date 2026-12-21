import { OllamaEmbeddings } from "@langchain/ollama";
import { executeQuery } from "../config/postgresAgeDatabase.js";

const EMBEDDING_DIMENSIONS = 1024;
const EMBEDDING_BATCH_SIZE = 64;

function parseAgtypeString(value, fieldName) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "string") {
    throw new Error(`Expected ${fieldName} to be an AGE string value`);
  }
  return parsed;
}

function serializeEmbedding(vector, term) {
  if (
    !Array.isArray(vector) ||
    vector.length !== EMBEDDING_DIMENSIONS ||
    vector.some((value) => !Number.isFinite(value))
  ) {
    throw new Error(
      `Invalid ${EMBEDDING_DIMENSIONS}-dimension embedding for ${term.tableName}.${term.nodeName}`,
    );
  }
  return JSON.stringify(vector);
}

async function saveTerms(terms, vectors) {
  const values = [];
  const placeholders = terms.map((term, index) => {
    const offset = index * 3;
    values.push(
      term.tableName,
      term.nodeName,
      serializeEmbedding(vectors[index], term),
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}::vector)`;
  });

  await executeQuery(
    `INSERT INTO public.terms (table_name, node_name, embedding)
     VALUES ${placeholders.join(", ")}
     ON CONFLICT (table_name, node_name)
     DO UPDATE SET embedding = EXCLUDED.embedding`,
    values,
  );
}

export async function thirdStageImport() {
  const graphName = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
  const graphLiteral = `'${graphName.replace(/'/g, "''")}'`;

  await executeQuery("CREATE EXTENSION IF NOT EXISTS vector");
  await executeQuery("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  await executeQuery(`
    CREATE TABLE IF NOT EXISTS public.terms (
      table_name TEXT NOT NULL,
      node_name TEXT NOT NULL,
      embedding VECTOR(${EMBEDDING_DIMENSIONS}) NOT NULL,
      PRIMARY KEY (table_name, node_name)
    )
  `);
  await executeQuery(`
    CREATE INDEX IF NOT EXISTS terms_node_name_trgm_idx
    ON public.terms USING gin (node_name gin_trgm_ops)
  `);

  const result = await executeQuery(`
    SELECT DISTINCT table_name, node_name
    FROM cypher(${graphLiteral}, $$
      MATCH (n:Table)
      RETURN 'Table' AS node_type, n.schema AS schema,
             n.name AS table_name, n.name AS node_name
      UNION ALL
      MATCH (n:Column)
      RETURN 'Column' AS node_type, n.schema AS schema,
             n.table AS table_name, n.name AS node_name
    $$) AS (
      node_type agtype,
      schema agtype,
      table_name agtype,
      node_name agtype
    )
    WHERE table_name IS NOT NULL AND node_name IS NOT NULL
    ORDER BY table_name, node_name
  `);
  const terms = result.rows.map((row) => ({
    tableName: parseAgtypeString(row.table_name, "table_name"),
    nodeName: parseAgtypeString(row.node_name, "node_name"),
  }));

  const embeddings = new OllamaEmbeddings({
    model: process.env.OLLAMA_EMBEDDING_MODEL ?? "qwen3-embedding:latest",
    baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
    keepAlive: "10m",
    dimensions: EMBEDDING_DIMENSIONS,
  });

  for (let offset = 0; offset < terms.length; offset += EMBEDDING_BATCH_SIZE) {
    const batch = terms.slice(offset, offset + EMBEDDING_BATCH_SIZE);
    const vectors = await embeddings.embedDocuments(
      batch.map(({ tableName, nodeName }) =>
        `${tableName} ${nodeName}`.toUpperCase(),
      ),
    );
    if (vectors.length !== batch.length) {
      throw new Error(
        `Ollama returned ${vectors.length} embeddings for ${batch.length} terms`,
      );
    }
    await saveTerms(batch, vectors);
    console.log(
      `📊 Embedded ${Math.min(offset + batch.length, terms.length)} of ${terms.length} terms`,
    );
  }

  console.log(
    `✅ Imported ${terms.length} node-name embeddings into public.terms`,
  );
  return { termCount: terms.length };
}
