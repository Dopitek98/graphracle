import express from "express";
import { randomUUID } from "node:crypto";
import {
  Annotation,
  END,
  MemorySaver,
  Send,
  START,
  StateGraph,
} from "@langchain/langgraph";
import { decomposeQuery } from "./retrieve/decomposeQuery.js";
import { findRelevantNodes } from "./retrieve/findRelevantNodes.js";
import { reciprocalRankFusion } from "./retrieve/reciprocalRankFusion.js";
import { sequentialDijkstra } from "./retrieve/sequentialDijkstra.js";
import { fetchUsedTables, generateSql } from "./retrieve/generateSql.js";
import { analyzeQuery } from "./retrieve/analyzeQuery.js";
import {
  initializeDatabase as initializeAgeDatabase,
  closeDatabase as closeAgeDatabase,
} from "./config/postgresDatabase.js";
import {
  initializeDatabase as initializeOracleDatabase,
  closeDatabase as closeOracleDatabase,
} from "./config/oracleDatabase.js";
import { closeCopilotClient, getCopilotUsage } from "./llm/chatCopilot.js";
import { persistResults } from "./results/persistResults.js";

const QuestionState = Annotation.Root({
  question: Annotation(),
  keywords: Annotation(),
  lexicalMatches: Annotation(),
  embeddingMatches: Annotation(),
  communityMatches: Annotation(),
  schemaKeywordMatches: Annotation(),
  fusedMatches: Annotation(),
  path: Annotation(),
  usedTables: Annotation(),
  sqlQuery: Annotation(),
  queryRows: Annotation(),
  queryAnalysis: Annotation(),
});

const retrievalPipeline = new StateGraph(QuestionState)
  .addNode("findRelevantNodes", async (state) =>
    findRelevantNodes(state.question),
  )
  .addNode("reciprocalRankFusion", (state) => ({
    fusedMatches: reciprocalRankFusion({
      keywords: state.keywords,
      lexicalMatches: state.lexicalMatches,
      embeddingMatches: state.embeddingMatches,
      communityMatches: state.communityMatches,
    }),
  }))
  .addNode("sequentialDijkstra", async (state) => ({
    path: await sequentialDijkstra(state.fusedMatches),
  }))
  .addNode("fetchUsedTables", async (state) => ({
    usedTables: await fetchUsedTables(state.path),
  }))
  .addNode("generateSql", generateSql)
  .addNode("analyzeQuery", analyzeQuery)
  .addEdge(START, "findRelevantNodes")
  .addEdge("findRelevantNodes", "reciprocalRankFusion")
  .addEdge("reciprocalRankFusion", "sequentialDijkstra")
  .addEdge("sequentialDijkstra", "fetchUsedTables")
  .addEdge("fetchUsedTables", "generateSql")
  .addEdge("generateSql", "analyzeQuery")
  .addEdge("analyzeQuery", END)
  .compile();

const RetrievalState = Annotation.Root({
  question: Annotation(),
  questions: Annotation(),
  results: Annotation({
    reducer: (current, update) =>
      [...current, ...update].sort((left, right) => left.index - right.index),
    default: () => [],
  }),
});

const retrievalWorkflow = new StateGraph(RetrievalState)
  .addNode("decomposeQuery", async (state) => ({
    questions: await decomposeQuery(state.question),
  }))
  .addNode("processQuestion", async ({ question, index }) => ({
    results: [
      {
        index,
        question,
        ...(await retrievalPipeline.invoke({ question })),
      },
    ],
  }))
  .addEdge(START, "decomposeQuery")
  .addConditionalEdges("decomposeQuery", (state) =>
    state.questions.map(
      (question, index) => new Send("processQuestion", { question, index }),
    ),
  )
  .addEdge("processQuestion", END)
  .compile({ checkpointer: new MemorySaver() });

const app = express();
app.use(express.json());

app.post("/api/nl2sql", async (request, response) => {
  const { question } = request.body ?? {};
  if (typeof question !== "string" || question.trim().length === 0) {
    response.status(400).json({ error: "question must be a non-empty string" });
    return;
  }

  try {
    const result = await retrievalWorkflow.invoke(
      { question: question.trim() },
      { configurable: { thread_id: randomUUID() } },
    );
    await persistResults(result.results, getCopilotUsage());
    response.json({ results: result.results });
  } catch (error) {
    console.error("NL2SQL request failed:", error);
    response.status(500).json({ error: "Failed to process the question" });
  }
});

const port = Number(process.env.NL2SQL_SERVER_PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("NL2SQL_SERVER_PORT must be a valid TCP port");
}

let ageInitialized = false;
let oracleInitialized = false;

try {
  await initializeAgeDatabase();
  ageInitialized = true;
  await initializeOracleDatabase();
  oracleInitialized = true;
} catch (error) {
  if (oracleInitialized) await closeOracleDatabase();
  if (ageInitialized) await closeAgeDatabase();
  throw error;
}

const server = app.listen(port, "127.0.0.1", () => {
  console.log(`NL2SQL server listening at http://127.0.0.1:${port}`);
});

async function shutdown() {
  server.close(async (error) => {
    if (error) {
      console.error("Failed to close NL2SQL server:", error);
      process.exitCode = 1;
    }

    for (const [label, close] of [
      ["Oracle", closeOracleDatabase],
      ["PostgreSQL AGE", closeAgeDatabase],
      ["Copilot client", closeCopilotClient],
    ]) {
      try {
        await close();
      } catch (closeError) {
        console.error(`Failed to close ${label}:`, closeError);
        process.exitCode = 1;
      }
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
