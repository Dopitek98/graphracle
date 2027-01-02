export const NODE_TYPES = Object.freeze({
  TABLE: "Table",
  COLUMN: "Column",
});

export const EDGE_TYPES = Object.freeze({
  COLUMN: "column",
  FOREIGN_KEY: "foreign_key",
  CERTAIN_INDIRECT_MATCH: "certain_indirect_match",
  AVERAGE_INDIRECT_MATCH: "average_indirect_match",
  WEAK_INDIRECT_MATCH: "weak_indirect_match",
  RELATED: "related",
});

export const GRAPH_NAMES = Object.freeze({
  ORACLE: "oracle_graph",
  COMMUNITY: "community_graph",
});
