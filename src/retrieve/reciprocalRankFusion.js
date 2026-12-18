const LEXICAL_WEIGHT = 0.7;
const EMBEDDING_WEIGHT = 0.3;
const RRF_CONSTANT = 60;
const RESULTS_PER_KEYWORD = 5;

export function reciprocalRankFusion({
  keywords,
  lexicalMatches,
  embeddingMatches,
}) {
  const fusedMatches = [];

  for (const keyword of keywords) {
    const scoresByNode = new Map();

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

        const score = weight / (RRF_CONSTANT + index + 1);
        scoresByNode.set(key, (scoresByNode.get(key) ?? 0) + score);
      });
    }

    const rankedMatches = [...scoresByNode.entries()]
      .map(([key, score]) => {
        const [table_name, node_name] = JSON.parse(key);
        return { keyword, table_name, node_name, score };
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
