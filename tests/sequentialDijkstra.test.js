import assert from "node:assert/strict";
import test from "node:test";
import { findSequentialPath } from "../src/retrieve/sequentialDijkstra.js";

function node(identity, table_name, node_name) {
  return { identity, table_name, node_name };
}

function edge(source, target, value, type = "foreign_key") {
  return { source, target, value, type };
}

test("keeps the top-ranked match when its route is possible even if another is shorter", () => {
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

  assert.equal(results.cost, 3);
  assert.deepEqual(results.tables, ["A", "D", "C"]);
  assert.equal(results.path[0].node.node_name, "Start");
  assert.equal(results.path.at(-1).node.node_name, "Destination");
});

test("tries each keyword group as the route start and selects the cheapest order", () => {
  const graph = {
    nodes: [
      node("a", "A", "A"),
      node("f", "F", "F"),
      node("j", "J", "J"),
    ],
    edges: [edge("a", "f", 1), edge("a", "j", 1)],
  };

  const result = findSequentialPath(
    [
      { keyword: "first", table_name: "A", node_name: "A" },
      { keyword: "second", table_name: "F", node_name: "F" },
      { keyword: "third", table_name: "J", node_name: "J" },
    ],
    graph,
  );

  assert.equal(result.cost, 2);
  assert.deepEqual(result.tables, ["J", "A", "F"]);
  assert.deepEqual(
    result.path.map(({ node: pathNode }) => pathNode.node_name),
    ["J", "A", "F"],
  );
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
  assert.deepEqual(result.tables, ["A", "C"]);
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
  assert.deepEqual(result.tables, ["A", "B"]);
  assert.equal(result.path[1].edge.match_type, "Column");
});
