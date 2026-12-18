import { ChatOllama } from "@langchain/ollama";
import { z } from "zod";
import { executeQuery } from "../config/postgresAgeDatabase.js";

function normalizeSearchTerm(value) {
  return value
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function singularize(word) {
  if (word.endsWith("ies") && word.length > 3) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 1) {
    return word.slice(0, -1);
  }
  return word;
}

function pluralize(word) {
  if (word.endsWith("y") && word.length > 1 && !/[aeiou]y$/.test(word)) {
    return `${word.slice(0, -1)}ies`;
  }
  if (word.endsWith("ss")) {
    return `${word}es`;
  }
  if (word.endsWith("s")) {
    return word;
  }
  return `${word}s`;
}

function addWordForms(searchTerms, word) {
  searchTerms.add(word);
  searchTerms.add(singularize(word));
  searchTerms.add(pluralize(word));
}

export function createInitialSearchTerms(nodeName) {
  const searchTerms = new Set();
  const words = normalizeSearchTerm(nodeName).split(" ");
  const hasUnderscore = nodeName.includes("_");
  const endsWithId = hasUnderscore && words[words.length - 1] === "id";
  const endsWithName = hasUnderscore && words[words.length - 1] === "name";
  const coreWords = endsWithId || endsWithName ? words.slice(0, -1) : words;

  for (const word of coreWords) {
    addWordForms(searchTerms, word);
  }

  if (endsWithName) {
    const singularPhrase = coreWords.map(singularize).join(" ");
    const pluralPhrase = coreWords
      .map((word, index) =>
        index === coreWords.length - 1 ? pluralize(word) : singularize(word),
      )
      .join(" ");
    searchTerms.add(`${singularPhrase} name`);
    searchTerms.add(`${pluralPhrase} name`);
  } else if (!endsWithId) {
    const phrase = words.join(" ");
    searchTerms.add(phrase);
    if (words.length > 1) {
      searchTerms.add(words.map(singularize).join(" "));
      searchTerms.add(
        words
          .map((word, index) =>
            index === words.length - 1 ? pluralize(word) : singularize(word),
          )
          .join(" "),
      );
    }
  }

  return searchTerms;
}

const SearchTermsSchema = z.object({
  search_terms: z.array(z.string().trim().min(1)).length(10),
});

export async function fourthStageImport() {
  await executeQuery(`
    ALTER TABLE public.terms
    ADD COLUMN IF NOT EXISTS search_terms TEXT[] NOT NULL DEFAULT '{}'
  `);

  const allowOverwrite =
    process.env.IMPORT_STAGE_4_OVERWRITE_ALLOW?.trim().toLowerCase() === "true";
  const emptyTermsFilter = allowOverwrite
    ? ""
    : "WHERE COALESCE(cardinality(search_terms), 0) = 0";
  const result = await executeQuery(`
    SELECT table_name, node_name
    FROM public.terms
    ${emptyTermsFilter}
    ORDER BY table_name, node_name
  `);

  const model = new ChatOllama({
    model: process.env.OLLAMA_CHAT_MODEL ?? "qwen3.5:9b",
    baseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
    keepAlive: "10m",
    temperature: 0,
  }).withStructuredOutput(SearchTermsSchema);

  for (const [index, row] of result.rows.entries()) {
    const searchTerms = createInitialSearchTerms(row.node_name);
    try {
      const response = await model.invoke(
        `Generate exactly 10 distinct, concise search terms that are synonyms or common singular/plural alternatives for the database identifier "${row.node_name}". Return lowercase words or short phrases only. Do not include explanations.`,
      );
      const parsed = SearchTermsSchema.parse(response);
      const generatedTerms = parsed.search_terms.map(normalizeSearchTerm);
      if (new Set(generatedTerms).size !== 10) {
        console.warn(
          `Ollama returned fewer than 10 distinct search terms for ${row.table_name}.${row.node_name}`,
        );
      }

      for (const term of generatedTerms) {
        searchTerms.add(term);
      }
    } catch (error) {
      console.warn(
        `Could not generate valid search terms for ${row.table_name}.${row.node_name}; saving heuristic terms only`,
        error,
      );
    }

    await executeQuery(
      `UPDATE public.terms
       SET search_terms = $3
       WHERE table_name = $1 AND node_name = $2`,
      [row.table_name, row.node_name, [...searchTerms]],
    );
    console.log(
      `📊 Created search terms for ${index + 1} of ${result.rows.length} nodes`,
    );
  }

  console.log(
    `✅ Added search terms to ${result.rows.length} records in public.terms`,
  );
  return { termCount: result.rows.length };
}
