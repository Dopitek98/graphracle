import assert from "node:assert/strict";
import test from "node:test";
import { findSequentialPath } from "../src/retrieve/sequentialDijkstra.js";

function node(identity, table_name, node_name) {
  return { identity, table_name, node_name };
}

function edge(source, target, value, type = "foreign_key") {
  return { source, target, value, type };
}

test("uses the highest-ranked reachable entries and returns weighted path steps", () => {
  const graph = {
    nodes: [
      node("a", "A", "Start"),
      node("b", "B", "Fallback"),
      node("c", "C", "Destination"),
      node("d", "D", "Intermediate"),
    ],
    edges: [
      edge("a", "d", 2, "certain_indirect_match"),
      edge("d", "c", 1),
      edge("b", "c", 0.5),
    ],
  };
  const results = findSequentialPath(
    [
      { keyword: "start", table_name: "A", node_name: "Start" },
      { keyword: "start", table_name: "B", node_name: "Fallback" },
      { keyword: "destination", table_name: "C", node_name: "Destination" },
    ],
    graph,
  );

  assert.deepEqual(results, {
    cost: 3,
    path: [
      {
        order: 0,
        node: { table_name: "A", node_name: "Start" },
        edge: null,
      },
      {
        order: 1,
        node: { table_name: "D", node_name: "Intermediate" },
        edge: {
          table_name: "A",
          weight: 2,
          match_type: "Certain indirect match",
        },
      },
      {
        order: 2,
        node: { table_name: "C", node_name: "Destination" },
        edge: {
          table_name: "D",
          weight: 1,
          match_type: "Foreign key",
        },
      },
    ],
  });
});

test("falls back to a lower-ranked match when the top entry cannot reach the next keyword", () => {
  const graph = {
    nodes: [
      node("top", "A", "Unconnected"),
      node("fallback", "B", "Connected"),
      node("destination", "C", "Destination"),
    ],
    edges: [edge("fallback", "destination", 1)],
  };

  const result = findSequentialPath(
    [
      { keyword: "first", table_name: "A", node_name: "Unconnected" },
      { keyword: "first", table_name: "B", node_name: "Connected" },
      { keyword: "second", table_name: "C", node_name: "Destination" },
    ],
    graph,
  );

  assert.equal(result.path[0].node.node_name, "Connected");
  assert.equal(result.cost, 1);
});

test("falls back to a lower-ranked destination when the top destination is unreachable", () => {
  const graph = {
    nodes: [
      node("start", "A", "Start"),
      node("top", "B", "Top destination"),
      node("fallback", "C", "Reachable destination"),
    ],
    edges: [edge("start", "fallback", 2)],
  };

  const result = findSequentialPath(
    [
      { keyword: "start", table_name: "A", node_name: "Start" },
      { keyword: "destination", table_name: "B", node_name: "Top destination" },
      { keyword: "destination", table_name: "C", node_name: "Reachable destination" },
    ],
    graph,
  );

  assert.equal(result.path.at(-1).node.node_name, "Reachable destination");
  assert.equal(result.cost, 2);
});

test("returns the unreachable-entry message when no candidate combination connects", () => {
  const graph = {
    nodes: [node("a", "A", "Start"), node("b", "B", "Destination")],
    edges: [],
  };

  assert.equal(
    findSequentialPath(
      [
        { keyword: "start", table_name: "A", node_name: "Start" },
        { keyword: "destination", table_name: "B", node_name: "Destination" },
      ],
      graph,
    ),
    'not possible to reach a given entries "A.Start","B.Destination"',
  );
});

test("treats Apache AGE relationships as traversable in either direction", () => {
  const graph = {
    nodes: [node("a", "A", "Start"), node("b", "B", "Destination")],
    edges: [edge("b", "a", 1.5, "column")],
  };

  const result = findSequentialPath(
    [
      { keyword: "start", table_name: "A", node_name: "Start" },
      { keyword: "destination", table_name: "B", node_name: "Destination" },
    ],
    graph,
  );

  assert.equal(result.cost, 1.5);
  assert.equal(result.path[1].edge.match_type, "Column");
});
