import { OllamaEmbeddings } from "@langchain/ollama";
import { z } from "zod";
import { executeQuery } from "../config/postgresDatabase.js";
import { createCopilotStructuredAgent } from "../llm/chatCopilot.js";

const EMBEDDING_DIMENSIONS = 1024;
const RESULTS_PER_KEYWORD = 5;
const RESULTS_PER_COMMUNITY = 5;
const MIN_LEXICAL_SCORE = 0.85;
const STOP_WORDS = new Set([
  "a",
  "about",
  "an",
  "and",
  "are",
  "at",
  "be",
  "by",
  "can",
  "could",
  "currently",
  "did",
  "do",
  "does",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "number",
  "numer",
  "of",
  "on",
  "or",
  "please",
  "should",
  "tell",
  "the",
  "to",
  "was",
  "what",
  "when",
  "where",
  "which",
  "who",
  "with",
  "would",
]);

const KeywordSchema = z.object({
  keywords: z.array(z.string()),
});

const keywordAgent = createCopilotStructuredAgent({
  name: "keyword_extractor",
  schema: KeywordSchema,
  model: process.env.COPILOT_MODEL,
  prompt:
    'Extract the meaningful database-search keywords from the user\'s question. Exclude stop words, question words, numeric values and identifiers, but keep the nouns that describe them. Return lowercase keywords or short phrases only. Example: "In which country currently is my package with number 5455?" -> ["country", "package"].',
});

function normalizeKeywords(values) {
  const keywords = new Set();
  for (const value of values) {
    const words = value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\s-]/gu, " ")
      .trim()
      .split(/\s+/)
      .filter((word) => word && !STOP_WORDS.has(word) && !/^\d+$/.test(word));
    if (words.length > 0) {
      keywords.add(words.join(" "));
    }
  }
  return [...keywords];
}

export function extractQueryWords(question) {
  return [
    ...new Set(
      normalizeKeywords(question.split(/\s+/)).flatMap((keyword) =>
        keyword.split(/[\s-]+/),
      ),
    ),
  ];
}

export function generateKeywordCombinations(keywords) {
  const combinations = [];
  const seenCombinations = new Set();
  const selected = [];

  function addCombinationsOfLength(length) {
    if (selected.length === length) {
      const combination = selected.join(" ");
      if (!seenCombinations.has(combination)) {
        seenCombinations.add(combination);
        combinations.push(combination);
      }
      return;
    }

    for (const keyword of keywords) {
      if (selected.includes(keyword)) {
        continue;
      }
      selected.push(keyword);
      addCombinationsOfLength(length);
      selected.pop();
    }
  }

  for (let length = 2; length <= Math.min(3, keywords.length); length += 1) {
    addCombinationsOfLength(length);
  }

  return combinations;
}

function parseEmbedding(value, description) {
  const embedding = typeof value === "string" ? JSON.parse(value) : value;
  if (
    !Array.isArray(embedding) ||
    embedding.length !== EMBEDDING_DIMENSIONS ||
    embedding.some((component) => !Number.isFinite(Number(component)))
  ) {
    throw new Error(
      `Invalid ${EMBEDDING_DIMENSIONS}-dimension embedding for ${description}`,
    );
  }
  return embedding.map(Number);
}

function cosineSimilarity(left, right) {
  if (
    left.length !== right.length ||
    left.length === 0 ||
    left.some((value) => !Number.isFinite(value)) ||
    right.some((value) => !Number.isFinite(value))
  ) {
    throw new Error("Cannot compare invalid or mismatched embeddings");
  }

  let dotProduct = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dotProduct += left[index] * right[index];
    leftMagnitude += left[index] ** 2;
    rightMagnitude += right[index] ** 2;
  }

  if (leftMagnitude === 0 || rightMagnitude === 0) {
    throw new Error("Cannot compare zero-magnitude embeddings");
  }
  return dotProduct / Math.sqrt(leftMagnitude * rightMagnitude);
}

async function extractKeywords(question) {
  // const model = new ChatOllama({
  //   model: process.env.OLLAMA_CHAT_MODEL ?? "qwen3.5:9b",
  //   baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
  //   keepAlive: "10m",
  //   temperature: 0,
  // }).withStructuredOutput(KeywordSchema);

  const { structuredResponse } = await keywordAgent.invoke({
    messages: [{ role: "user", content: `Question: ${question}` }],
  });
  const keywords = normalizeKeywords(structuredResponse.keywords);
  if (keywords.length === 0) {
    throw new Error(
      "No searchable keywords could be extracted from the question",
    );
  }
  return keywords;
}

export async function findRelevantNodes(question) {
  if (typeof question !== "string" || question.trim().length === 0) {
    throw new TypeError("question must be a non-empty string");
  }

  const keywords = await extractKeywords(question);
  const combinationKeywords = generateKeywordCombinations(keywords).filter(
    (keyword) => !keywords.includes(keyword),
  );
  const searchKeywords = [...keywords, ...combinationKeywords];
  const embeddings = new OllamaEmbeddings({
    model: process.env.OLLAMA_EMBEDDING_MODEL ?? "qwen3-embedding:latest",
    baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
    keepAlive: "10m",
    dimensions: EMBEDDING_DIMENSIONS,
  });
  const questionEmbeddingPromise = embeddings.embedQuery(question);

  const [
    lexicalResult,
    termsResult,
    communityResult,
    schemaKeywordResult,
    keywordEmbeddings,
  ] = await Promise.all([
    executeQuery(
      `WITH candidates AS (
         SELECT
           query.keyword,
           query.is_combination,
           t.table_name,
           t.node_name,
           t.communities_id,
           candidate.term AS matched_word,
           CASE
             WHEN lower(candidate.term) = lower(query.keyword) THEN 1.0
             ELSE similarity(lower(candidate.term), lower(query.keyword))
           END AS score
         FROM public.terms AS t
         CROSS JOIN LATERAL unnest(
           COALESCE(t.search_terms, ARRAY[]::text[]) || ARRAY[t.node_name]
         ) AS candidate(term)
         CROSS JOIN (
           SELECT keyword, false AS is_combination
           FROM unnest($1::text[]) AS normal_keyword(keyword)
           UNION ALL
           SELECT keyword, true AS is_combination
           FROM unnest($2::text[]) AS combination_keyword(keyword)
         ) AS query
         WHERE t.node_name <> t.table_name
       ),
       node_scores AS (
         SELECT
           keyword,
           is_combination,
           table_name,
           node_name,
           communities_id,
           MAX(score) AS score,
           (array_agg(matched_word ORDER BY score DESC, matched_word))[1]
             AS matched_word
         FROM candidates
           GROUP BY
             keyword,
             is_combination,
             table_name,
             node_name,
             communities_id
       ),
       ranked_nodes AS (
         SELECT
           keyword,
           is_combination,
           table_name,
           node_name,
           communities_id,
           score,
           matched_word,
           row_number() OVER (
             PARTITION BY keyword, is_combination
             ORDER BY score DESC, table_name, node_name
           ) AS keyword_rank
         FROM node_scores
         WHERE (is_combination AND score > $4::real)
            OR (NOT is_combination AND score > 0)
       )
       SELECT keyword, table_name, node_name, communities_id, matched_word, score
       FROM ranked_nodes
       WHERE keyword_rank <= $3::int
       ORDER BY keyword, keyword_rank`,
      [keywords, combinationKeywords, RESULTS_PER_KEYWORD, MIN_LEXICAL_SCORE],
    ),
    executeQuery(
      `SELECT
         t.table_name,
         t.node_name,
         t.communities_id,
         t.embedding::text AS embedding,
         query.keyword,
         best_match.term AS matched_word
       FROM public.terms AS t
       CROSS JOIN unnest($1::text[]) AS query(keyword)
       CROSS JOIN LATERAL (
         SELECT candidate.term
         FROM unnest(
           COALESCE(t.search_terms, ARRAY[]::text[]) || ARRAY[t.node_name]
         ) AS candidate(term)
         ORDER BY
           CASE
             WHEN lower(candidate.term) = lower(query.keyword) THEN 1.0
             ELSE similarity(lower(candidate.term), lower(query.keyword))
           END DESC,
           candidate.term
         LIMIT 1
       ) AS best_match
       WHERE t.node_name <> t.table_name`,
      [keywords],
    ),
    questionEmbeddingPromise.then((embedding) => {
      const vector = parseEmbedding(embedding, "user question");
      return executeQuery(
        `WITH all_communities AS (
           SELECT * FROM public.communities c
         )
         SELECT
           c.id,
           c.community_name,
           c.description,
           1 - (c.embedded_description <=> $1::vector) AS score
         FROM all_communities AS c
         WHERE c.embedded_description IS NOT NULL
         ORDER BY c.embedded_description <=> $1::vector, c.id
         LIMIT $2::int`,
        [JSON.stringify(vector), RESULTS_PER_COMMUNITY],
      );
    }),
    executeQuery(
      `WITH query_words AS (
         SELECT DISTINCT word
         FROM unnest($1::text[]) AS query(word)
       ),
       keyword_matches AS (
         SELECT
           c.id,
           c.community_name,
           count(DISTINCT query_words.word)::real AS score,
           array_agg(DISTINCT query_words.word ORDER BY query_words.word)
             AS matched_words
         FROM public.communities AS c
         CROSS JOIN LATERAL unnest(c.schema_keyword)
           AS schema_keyword(keyword)
         CROSS JOIN LATERAL regexp_split_to_table(
           lower(schema_keyword.keyword),
           '[^[:alnum:]_]+'
         ) AS schema_word(word)
         JOIN query_words ON query_words.word = schema_word.word
         GROUP BY c.id, c.community_name
       )
       SELECT id, community_name, score, matched_words
       FROM keyword_matches
       ORDER BY score DESC, community_name, id
       LIMIT $2::int`,
      [extractQueryWords(question), RESULTS_PER_COMMUNITY],
    ),
    embeddings.embedDocuments(keywords),
  ]);

  if (keywordEmbeddings.length !== keywords.length) {
    throw new Error(
      `Ollama returned ${keywordEmbeddings.length} embeddings for ${keywords.length} keywords`,
    );
  }
  const queryVectors = keywordEmbeddings.map((embedding, index) =>
    parseEmbedding(embedding, `keyword "${keywords[index]}"`),
  );
  const termVectors = termsResult.rows.map((row) => ({
    row,
    vector: parseEmbedding(row.embedding, `${row.table_name}.${row.node_name}`),
  }));
  const embeddingMatches = queryVectors.flatMap((queryVector, keywordIndex) =>
    termVectors
      .filter(({ row }) => row.keyword === keywords[keywordIndex])
      .map(({ row, vector }) => ({
        keyword: row.keyword,
        table_name: row.table_name,
        node_name: row.node_name,
        communities_id: row.communities_id,
        matched_word: row.matched_word,
        score: cosineSimilarity(queryVector, vector),
      }))
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.table_name.localeCompare(right.table_name) ||
          left.node_name.localeCompare(right.node_name),
      )
      .slice(0, RESULTS_PER_KEYWORD),
  );

  return {
    keywords: searchKeywords,
    lexicalMatches: lexicalResult.rows,
    embeddingMatches,
    communityMatches: communityResult.rows,
    schemaKeywordMatches: schemaKeywordResult.rows,
  };
}
