import { OllamaEmbeddings } from "@langchain/ollama";
import { z } from "zod";
import {
  executeQuery,
  executeTransaction,
} from "../config/postgresDatabase.js";
import { ChatCopilot } from "../llm/chatCopilot.js";

const COMMUNITY_GRAPH = "community_graph";
const EMBEDDING_DIMENSIONS = 1024;

const DescriptionSchema = z.object({
  description: z.string().trim().min(1),
});

const KeywordSchema = z.object({
  keywords: z.array(z.string().trim().min(1)).min(1),
});

function validateGraphName(graphName) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(graphName)) {
    throw new Error("Graph name must contain only letters, numbers, and underscores");
  }
}

function sqlStringLiteral(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

function parseAgtypeString(value, fieldName) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "string" || parsed.length === 0) {
    throw new Error(`Expected ${fieldName} to be a non-empty AGE string`);
  }
  return parsed;
}

export function groupCommunityTables(rows) {
  const communities = new Map();
  const tableCommunities = new Map();

  for (const { community, tableName } of rows) {
    if (typeof community !== "string" || community.length === 0) {
      throw new Error("Community label must be a non-empty string");
    }
    if (typeof tableName !== "string" || tableName.length === 0) {
      throw new Error(`Table name for ${community} must be a non-empty string`);
    }

    const existingCommunity = tableCommunities.get(tableName);
    if (existingCommunity && existingCommunity !== community) {
      throw new Error(
        `Table name "${tableName}" belongs to multiple communities; terms cannot distinguish schemas`,
      );
    }
    tableCommunities.set(tableName, community);

    const tables = communities.get(community) ?? new Set();
    tables.add(tableName);
    communities.set(community, tables);
  }

  if (communities.size === 0) {
    throw new Error(`AGE graph "${COMMUNITY_GRAPH}" has no Table nodes`);
  }

  return [...communities.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, tables]) => ({
      name,
      tableNames: [...tables].sort((left, right) => left.localeCompare(right)),
    }));
}

function normalizeKeywords(values, communityName) {
  const normalized = new Map();
  for (const value of values) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`Invalid keyword returned for ${communityName}`);
    }
    const keyword = value.trim().toLowerCase();
    normalized.set(keyword, keyword);
  }
  if (normalized.size === 0) {
    throw new Error(`No keywords returned for ${communityName}`);
  }
  return [...normalized.values()];
}

function serializeEmbedding(vector, communityName) {
  if (
    !Array.isArray(vector) ||
    vector.length !== EMBEDDING_DIMENSIONS ||
    vector.some((value) => !Number.isFinite(value))
  ) {
    throw new Error(
      `Invalid ${EMBEDDING_DIMENSIONS}-dimension embedding for ${communityName}`,
    );
  }
  return JSON.stringify(vector);
}

export function buildDescriptionPrompt(tableNames) {
  return `Create a concise description of the database subject represented by these table names.

Use only useful subject and purpose information inferred from the table names. Do not mention community labels, IDs, clustering, schemas, uncertainty, or table-name lists. Do not invent columns or undocumented business facts. Return one or two concise sentences.

Table names: ${tableNames.join(", ")}`;
}

export async function createCommunitiesDescriptions({
  query = executeQuery,
  transaction = executeTransaction,
  descriptionGenerator,
  keywordGenerator,
  embeddings,
} = {}) {
  const graphName = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
  validateGraphName(graphName);
  validateGraphName(COMMUNITY_GRAPH);
  if (graphName === COMMUNITY_GRAPH) {
    throw new Error("Source graph and community graph must be different");
  }

  console.log(`🔍 Reading Table nodes from AGE graph "${COMMUNITY_GRAPH}"...`);
  const graphResult = await query(
    `SELECT community, table_name
     FROM cypher(${sqlStringLiteral(COMMUNITY_GRAPH)}, $$
       MATCH (table:Table)
       RETURN table.community, table.name
     $$) AS (community agtype, table_name agtype)`,
  );
  const communities = groupCommunityTables(
    graphResult.rows.map(({ community, table_name }) => ({
      community: parseAgtypeString(community, "community label"),
      tableName: parseAgtypeString(table_name, "Table name"),
    })),
  );
  console.log(
    `📋 Found ${graphResult.rows.length} Table nodes across ${communities.length} communities.`,
  );

  const chatModel =
    descriptionGenerator && keywordGenerator
      ? undefined
      : new ChatCopilot({ model: process.env.COPILOT_MODEL });
  const descriptionModel = chatModel?.withStructuredOutput(DescriptionSchema);
  const keywordModel = chatModel?.withStructuredOutput(KeywordSchema);
  const generateDescription =
    descriptionGenerator ??
    (async (community) => {
      const result = await descriptionModel.invoke(
        buildDescriptionPrompt(community.tableNames),
      );
      return DescriptionSchema.parse(result).description;
    });
  const generateKeywords =
    keywordGenerator ??
    (async (community, description) => {
      const result = await keywordModel.invoke(
        `Extract concise, meaningful database-schema search keywords for this database subject. Return lowercase words or short phrases based on the description and table names. Do not add explanations or include clustering or community terminology.\n\nDescription: ${description}\nTable names: ${community.tableNames.join(", ")}`,
      );
      return KeywordSchema.parse(result).keywords;
    });
  const embeddingModel =
    embeddings ??
    new OllamaEmbeddings({
      model: process.env.OLLAMA_EMBEDDING_MODEL ?? "qwen3-embedding:latest",
      baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
      keepAlive: "10m",
      dimensions: EMBEDDING_DIMENSIONS,
    });

  const generated = [];
  for (const [index, community] of communities.entries()) {
    console.log(
      `🤖 [${index + 1}/${communities.length}] Generating description for ${community.name} (${community.tableNames.length} tables)...`,
    );
    const description = await generateDescription(community);
    if (typeof description !== "string" || description.trim().length === 0) {
      throw new Error(`Empty description generated for ${community.name}`);
    }
    console.log(`📝 ${community.name}: ${description.trim()}`);
    console.log(`🔎 [${index + 1}/${communities.length}] Extracting keywords...`);
    const keywords = normalizeKeywords(
      await generateKeywords(community, description),
      community.name,
    );
    console.log(`🔑 ${community.name}: ${keywords.join(", ")}`);
    generated.push({ ...community, description: description.trim(), keywords });
  }

  console.log(
    `🧮 Embedding ${generated.length} community descriptions with Ollama...`,
  );
  const vectors = await embeddingModel.embedDocuments(
    generated.map(({ description }) => description),
  );
  if (vectors.length !== generated.length) {
    throw new Error(
      `Ollama returned ${vectors.length} embeddings for ${generated.length} communities`,
    );
  }
  console.log(`✅ Generated ${vectors.length} community embeddings.`);

  const rows = generated.map((community, index) => ({
    ...community,
    embedding: serializeEmbedding(vectors[index], community.name),
  }));

  console.log("🗄️ Preparing public.communities schema...");
  await query(`
    ALTER TABLE public.communities
    ADD COLUMN IF NOT EXISTS community_name TEXT
  `);
  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS communities_community_name_idx
    ON public.communities (community_name)
    WHERE community_name IS NOT NULL
  `);

  console.log(`💾 Saving metadata for ${rows.length} communities...`);
  const termCount = await transaction(async (execute) => {
    const communityIds = new Map();
    for (const [index, community] of rows.entries()) {
      const result = await execute(
        `INSERT INTO public.communities (
           community_name, description, embedded_description, schema_keyword
         )
         VALUES ($1, $2, $3::vector, $4::text[])
         ON CONFLICT (community_name) WHERE community_name IS NOT NULL
         DO UPDATE SET
           description = EXCLUDED.description,
           embedded_description = EXCLUDED.embedded_description,
           schema_keyword = EXCLUDED.schema_keyword
         RETURNING id`,
        [
          community.name,
          community.description,
          community.embedding,
          community.keywords,
        ],
      );
      if (result.rows.length !== 1) {
        throw new Error(`Failed to save community ${community.name}`);
      }
      communityIds.set(community.name, result.rows[0].id);
      console.log(
        `💾 [${index + 1}/${rows.length}] Saved ${community.name} (id ${result.rows[0].id}).`,
      );
    }

    await execute(
      "UPDATE public.terms SET communities_id = NULL WHERE communities_id IS NOT NULL",
    );
    console.log("🔗 Assigning community IDs to matching public.terms rows...");
    let updatedTermCount = 0;
    for (const community of rows) {
      const result = await execute(
        `UPDATE public.terms
         SET communities_id = $1
         WHERE table_name = ANY($2::text[])`,
        [communityIds.get(community.name), community.tableNames],
      );
      updatedTermCount += result.rowCount;
      console.log(
        `🔗 Assigned ${result.rowCount} terms to ${community.name}.`,
      );
    }
    const staleCommunities = await execute(
      `DELETE FROM public.communities
       WHERE community_name IS NOT NULL
         AND NOT (community_name = ANY($1::text[]))
         AND NOT EXISTS (
           SELECT 1
           FROM public.terms
           WHERE terms.communities_id = communities.id
         )`,
      [rows.map(({ name }) => name)],
    );
    console.log(
         `🧹 Removed ${staleCommunities.rowCount} stale community metadata records.`,
    );
    return updatedTermCount;
  });

  console.log(
    `✅ Created descriptions, embeddings, and keywords for ${rows.length} communities; assigned ${termCount} terms.`,
  );
  return { communityCount: rows.length, termCount };
}