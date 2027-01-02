const LEXICAL_WEIGHT = 0.7;
const EMBEDDING_WEIGHT = 0.3;
const RRF_CONSTANT = 60;
const RESULTS_PER_KEYWORD = 5;

export function reciprocalRankFusion({
  keywords,
  lexicalMatches,
  embeddingMatches,
  communityMatches = [],
}) {
  const fusedMatches = [];
  const communityMultipliers = new Map(
    communityMatches.slice(0, 3).map(({ id }, index) => [
      id,
      [1.5, 1.3, 1.2][index],
    ]),
  );

  for (const keyword of keywords) {
    const scoresByNode = new Map();
    const communityByNode = new Map();

    for (const [matches, weight] of [
      [lexicalMatches, LEXICAL_WEIGHT],
      [embeddingMatches, EMBEDDING_WEIGHT],
    ]) {
      const seenNodes = new Set();
      const keywordMatches = matches.filter(
        (match) => match.keyword === keyword,
      );

      keywordMatches.forEach((match, index) => {
        const key = JSON.stringify([match.table_name, match.node_name]);
        if (seenNodes.has(key)) {
          return;
        }
        seenNodes.add(key);

        if (match.communities_id !== null && match.communities_id !== undefined) {
          communityByNode.set(key, match.communities_id);
        }
        const score = weight / (RRF_CONSTANT + index + 1);
        scoresByNode.set(key, (scoresByNode.get(key) ?? 0) + score);
      });
    }

    const rankedMatches = [...scoresByNode.entries()]
      .map(([key, score]) => {
        const [table_name, node_name] = JSON.parse(key);
        const communityMultiplier =
          communityMultipliers.get(communityByNode.get(key)) ?? 1;
        return {
          keyword,
          table_name,
          node_name,
          score: score * communityMultiplier,
        };
      })
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.table_name.localeCompare(right.table_name) ||
          left.node_name.localeCompare(right.node_name),
      )
      .slice(0, RESULTS_PER_KEYWORD);

    fusedMatches.push(
      ...rankedMatches.map(({ keyword, table_name, node_name }) => ({
        keyword,
        table_name,
        node_name,
      })),
    );
  }

  return fusedMatches;
}
