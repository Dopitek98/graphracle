import { executeQuery } from "../config/postgresDatabase.js";

const MATCH_TYPES = {
  column: "Column",
  foreign_key: "Foreign key",
  certain_indirect_match: "Certain indirect match",
  average_indirect_match: "Average indirect match",
  weak_indirect_match: "Weak indirect match",
};

function parseAgtype(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function normalizeNode(node) {
  const properties = node.properties ?? node.props ?? node;
  const labels = node.labels ?? [];
  const isColumn =
    Object.hasOwn(properties, "table") ||
    labels.includes("Column") ||
    node.kind === "Column";
  return {
    identity: node.identity ?? properties.identity,
    table_name:
      node.table_name ?? (isColumn ? properties.table : properties.name),
    node_name: node.node_name ?? properties.name,
    kind: node.kind ?? (isColumn ? "Column" : "Table"),
  };
}

function normalizeEdge(edge) {
  const properties = edge.properties ?? edge.props ?? edge;
  const type = edge.type ?? edge.edge_type ?? properties.type;
  const weight = Number(edge.weight ?? properties.weight ?? properties.value);
  if (!Number.isFinite(weight) || weight < 0) {
    throw new TypeError(
      `Graph edge ${type ?? "unknown"} must have a non-negative weight`,
    );
  }
  return {
    source: edge.source ?? properties.source,
    target: edge.target ?? properties.target,
    table_name: edge.table_name ?? properties.table_name,
    type,
    weight,
  };
}

function entryKey(tableName, nodeName) {
  return JSON.stringify([tableName, nodeName]);
}

function formatEntry(entry) {
  if (!entry) return "unknown";
  if (entry.table_name && entry.node_name) {
    return `${entry.table_name}.${entry.node_name}`;
  }
  return entry.keyword ?? entry.table_name ?? entry.node_name ?? "unknown";
}

function unreachableMessage(first, second) {
  return `not possible to reach a given entries "${formatEntry(first)}","${formatEntry(second)}"`;
}

function compareStates(left, right) {
  for (let index = 0; index < left.ranks.length; index += 1) {
    if (left.ranks[index] !== right.ranks[index]) {
      return left.ranks[index] - right.ranks[index];
    }
  }
  return left.cost - right.cost;
}

function shortestPathsFrom(start, nodes, adjacency) {
  const distances = new Map([[start, 0]]);
  const previous = new Map();
  const unsettled = new Set(nodes.keys());

  while (unsettled.size > 0) {
    let current;
    let currentDistance = Infinity;
    for (const identity of unsettled) {
      const distance = distances.get(identity) ?? Infinity;
      if (distance < currentDistance) {
        current = identity;
        currentDistance = distance;
      }
    }
    if (current === undefined) break;

    unsettled.delete(current);
    for (const edge of adjacency.get(current) ?? []) {
      if (!unsettled.has(edge.target)) continue;
      const distance = currentDistance + edge.weight;
      if (distance < (distances.get(edge.target) ?? Infinity)) {
        distances.set(edge.target, distance);
        previous.set(edge.target, { from: current, edge });
      }
    }
  }

  return { distances, previous };
}

function buildSegment(start, destination, shortestPaths) {
  if (!shortestPaths.distances.has(destination)) return undefined;
  if (start === destination) {
    return { cost: 0, nodeIds: [start], steps: [] };
  }

  const reversedSteps = [];
  let current = destination;
  while (current !== start) {
    const previous = shortestPaths.previous.get(current);
    if (!previous) return undefined;
    reversedSteps.push({
      from: previous.from,
      to: current,
      weight: previous.edge.weight,
      match_type: MATCH_TYPES[previous.edge.type] ?? previous.edge.type,
      table_name: previous.edge.table_name,
    });
    current = previous.from;
  }

  const steps = reversedSteps.reverse();
  return {
    cost: shortestPaths.distances.get(destination),
    nodeIds: [start, ...steps.map((step) => step.to)],
    steps,
  };
}

function toResult(state, nodes) {
  return {
    cost: state.cost,
    tables: [
      ...new Set(
        state.nodeIds.map((identity) => nodes.get(identity).table_name),
      ),
    ],
    path: state.nodeIds.map((identity, order) => {
      const node = nodes.get(identity);
      const step = order === 0 ? undefined : state.steps[order - 1];
      return {
        order,
        node: { table_name: node.table_name, node_name: node.node_name },
        edge: step
          ? {
              table_name: step.table_name ?? nodes.get(step.from).table_name,
              weight: step.weight,
              match_type: step.match_type,
            }
          : null,
      };
    }),
  };
}

export function findSequentialPath(reciprocalRankFusionResults, graph) {
  if (!Array.isArray(reciprocalRankFusionResults)) {
    throw new TypeError("reciprocalRankFusionResults must be an array");
  }
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError("graph must contain nodes and edges arrays");
  }
  if (reciprocalRankFusionResults.length === 0) {
    return { cost: 0, tables: [], path: [] };
  }

  const nodes = new Map();
  const nodesByEntry = new Map();
  for (const rawNode of graph.nodes) {
    const node = normalizeNode(rawNode);
    if (!node.identity || !node.table_name || !node.node_name) continue;
    nodes.set(node.identity, node);
    const key = entryKey(node.table_name, node.node_name);
    const current = nodesByEntry.get(key);
    if (!current || (node.kind === "Table" && current.kind !== "Table")) {
      nodesByEntry.set(key, node);
    }
  }

  const adjacency = new Map(
    [...nodes.keys()].map((identity) => [identity, []]),
  );
  for (const rawEdge of graph.edges) {
    const edge = normalizeEdge(rawEdge);
    if (!nodes.has(edge.source) || !nodes.has(edge.target)) continue;
    adjacency.get(edge.source).push({ ...edge, target: edge.target });
    adjacency.get(edge.target).push({ ...edge, target: edge.source });
  }
  for (const edges of adjacency.values()) {
    edges.sort(
      (left, right) =>
        left.target.localeCompare(right.target) ||
        left.weight - right.weight ||
        String(left.type).localeCompare(String(right.type)),
    );
  }

  const groupsByKeyword = new Map();
  for (const match of reciprocalRankFusionResults) {
    if (!match || typeof match.keyword !== "string") {
      throw new TypeError("Each fused match must have a keyword");
    }
    if (!groupsByKeyword.has(match.keyword)) {
      groupsByKeyword.set(match.keyword, []);
    }
    const matches = groupsByKeyword.get(match.keyword);
    const key = entryKey(match.table_name, match.node_name);
    if (!matches.some((candidate) => candidate.key === key)) {
      matches.push({
        key,
        match,
        node: nodesByEntry.get(key),
      });
    }
  }
  const groups = [...groupsByKeyword.values()];
  const candidateGroups = groups.map((group) =>
    group
      .map((candidate, rank) => ({ ...candidate, rank }))
      .filter((candidate) => candidate.node),
  );
  const unavailableGroup = candidateGroups.findIndex(
    (candidates) => candidates.length === 0,
  );
  if (unavailableGroup !== -1) {
    const first = groups[unavailableGroup][0]?.match;
    const second =
      groups.find((_, index) => index !== unavailableGroup)?.[0]?.match ??
      first;
    return unreachableMessage(first, second);
  }

  const shortestPathsByNode = new Map();
  let best;

  for (
    let startGroupIndex = 0;
    startGroupIndex < groups.length;
    startGroupIndex += 1
  ) {
    const groupOrder = Array.from(
      { length: groups.length },
      (_, offset) => (startGroupIndex + offset) % groups.length,
    );
    let states = candidateGroups[groupOrder[0]].map((candidate) => ({
      nodeId: candidate.node.identity,
      ranks: [candidate.rank],
      cost: 0,
      nodeIds: [candidate.node.identity],
      steps: [],
    }));

    while (states.length > 0 && states[0].ranks.length < groups.length) {
      const nextStates = new Map();
      const groupIndex = groupOrder[states[0].ranks.length];

      for (const state of states) {
        let shortestPaths = shortestPathsByNode.get(state.nodeId);
        if (!shortestPaths) {
          shortestPaths = shortestPathsFrom(state.nodeId, nodes, adjacency);
          shortestPathsByNode.set(state.nodeId, shortestPaths);
        }

        for (const candidate of candidateGroups[groupIndex]) {
          const segment = buildSegment(
            state.nodeId,
            candidate.node.identity,
            shortestPaths,
          );
          if (!segment) continue;

          const nextState = {
            nodeId: candidate.node.identity,
            ranks: [...state.ranks, candidate.rank],
            cost: state.cost + segment.cost,
            nodeIds: [...state.nodeIds, ...segment.nodeIds.slice(1)],
            steps: [...state.steps, ...segment.steps],
          };
          const current = nextStates.get(nextState.nodeId);
          if (!current || compareStates(nextState, current) < 0) {
            nextStates.set(nextState.nodeId, nextState);
          }
        }
      }

      states = [...nextStates.values()];
    }

    const route = states.reduce(
      (currentBest, state) =>
        !currentBest || compareStates(state, currentBest) < 0
          ? state
          : currentBest,
      undefined,
    );
    if (route && (!best || route.cost < best.cost)) {
      best = route;
    }
  }

  if (!best) {
    const first = groups[0][0]?.match;
    const second = groups[1]?.[0]?.match ?? first;
    return unreachableMessage(first, second);
  }

  return toResult(best, nodes);
}

async function loadGraph(graphName) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(graphName)) {
    throw new Error(
      "DB_POSTGRES_GRAPH_NAME must contain only letters, numbers, and underscores",
    );
  }
  const graphLiteral = `'${graphName.replace(/'/g, "''")}'`;
  const [nodeResult, edgeResult] = await Promise.all([
    executeQuery(
      `SELECT props FROM cypher(${graphLiteral}, $$MATCH (n) RETURN properties(n)$$) AS (props agtype)`,
    ),
    executeQuery(
      `SELECT source_props, target_props, edge_type, edge_props
       FROM cypher(${graphLiteral}, $$
         MATCH (source)-[r]->(target)
         RETURN properties(source), properties(target), type(r), properties(r)
       $$) AS (
         source_props agtype,
         target_props agtype,
         edge_type agtype,
         edge_props agtype
       )`,
    ),
  ]);

  const nodes = nodeResult.rows.map(({ props }) => parseAgtype(props));
  const edges = edgeResult.rows.map((row) => {
    const source = parseAgtype(row.source_props);
    const target = parseAgtype(row.target_props);
    const properties = parseAgtype(row.edge_props);
    return {
      source: source.identity,
      target: target.identity,
      type: parseAgtype(row.edge_type),
      ...properties,
    };
  });
  return { nodes, edges };
}

export async function sequentialDijkstra(reciprocalRankFusionResults) {
  const graphName = process.env.DB_POSTGRES_GRAPH_NAME || "oracle_graph";
  const graph = await loadGraph(graphName);
  return findSequentialPath(reciprocalRankFusionResults, graph);
}
