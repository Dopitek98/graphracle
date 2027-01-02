import { executeTransaction } from "../config/postgresDatabase.js";

export async function persistResults(
  results,
  usage,
  transaction = executeTransaction,
) {
  await transaction(async (query) => {
    const usageResult = await query(
      `INSERT INTO public.llm_usage (
         requests, premium_requests, input_tokens, output_tokens, cache_read_tokens, total_tokens
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        usage.requests,
        usage.premiumRequests,
        usage.inputTokens,
        usage.outputTokens,
        usage.cacheReadTokens,
        usage.totalTokens,
      ],
    );
    const usageId = usageResult.rows[0].id;

    for (const [modelName, modelUsage] of Object.entries(usage.byModel)) {
      await query(
        `INSERT INTO public.llm_models (
           llm_usage_id, model_name, requests, premium_requests, input_tokens, output_tokens
         )
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          usageId,
          modelName,
          modelUsage.requests,
          modelUsage.premiumRequests,
          modelUsage.inputTokens,
          modelUsage.outputTokens,
        ],
      );
    }

    for (const result of results) {
      const searchResult = await query(
        `INSERT INTO public.searches (
           question, dijkstra_path, reason, sufficient, query_keywords, llm_call_id,
           sql_query, community_matches, schema_keyword_matches
         )
         VALUES ($1, $2::jsonb, $3, $4, $5::text[], $6, $7, $8::jsonb, $9::jsonb)
         RETURNING id`,
        [
          result.question,
          JSON.stringify(result.path),
          result.queryAnalysis?.reason ?? null,
          result.queryAnalysis?.sufficient ?? null,
          result.keywords,
          usageId,
          result.sqlQuery,
          JSON.stringify(result.communityMatches ?? []),
          JSON.stringify(result.schemaKeywordMatches ?? []),
        ],
      );
      const searchId = searchResult.rows[0].id;

      if (result.lexicalMatches.length > 0) {
        await query(
          `INSERT INTO public.lexical_searches_data (
             search_id, keyword, table_name, node_name, matched_word, score
           )
           SELECT $1, match.keyword, match.table_name, match.node_name, match.matched_word, match.score
           FROM jsonb_to_recordset($2::jsonb) AS match(
             keyword text, table_name text, node_name text, matched_word text, score double precision
           )`,
          [searchId, JSON.stringify(result.lexicalMatches)],
        );
      }

      if (result.embeddingMatches.length > 0) {
        await query(
          `INSERT INTO public.semantic_searches_data (
             search_id, keyword, table_name, node_name, matched_word, score
           )
           SELECT $1, match.keyword, match.table_name, match.node_name, match.matched_word, match.score
           FROM jsonb_to_recordset($2::jsonb) AS match(
             keyword text, table_name text, node_name text, matched_word text, score double precision
           )`,
          [searchId, JSON.stringify(result.embeddingMatches)],
        );
      }

      if (result.fusedMatches.length > 0) {
        await query(
          `INSERT INTO public.hybrid_searches_data (search_id, keyword, table_name, node_name)
           SELECT $1, match.keyword, match.table_name, match.node_name
           FROM jsonb_to_recordset($2::jsonb) AS match(
             keyword text, table_name text, node_name text
           )`,
          [searchId, JSON.stringify(result.fusedMatches)],
        );
      }
    }
  });
}
