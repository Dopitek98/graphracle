import { Graph, leiden } from "leiden-ts";

export function validateResolution(resolution) {
  if (!Number.isFinite(resolution) || resolution <= 0) {
    throw new Error("Leiden resolution must be a positive finite number");
  }
}

export function assignCommunities(tables, edges, resolution = 1) {
  validateResolution(resolution);
  const identities = tables.map(({ identity }) => identity).sort();
  const indexes = new Map(identities.map((identity, index) => [identity, index]));
  if (indexes.size !== identities.length || identities.some((identity) => !identity || typeof identity !== "string")) {
    throw new Error("Table nodes must have unique, non-empty identities");
  }

  const pairs = new Map();
  for (const { source, target, value } of edges) {
    const from = indexes.get(source);
    const to = indexes.get(target);
    if (from === undefined || to === undefined) {
      throw new Error("Relationship references an unknown Table node");
    }
    if (!Number.isFinite(value) || value < 0) {
      throw new Error("Leiden edge weights must be finite, non-negative numbers");
    }
    if (from === to || value === 0) continue;

    const first = Math.min(from, to);
    const second = Math.max(from, to);
    const key = `${first},${second}`;
    const pair = pairs.get(key) ?? [first, second, 0];
    pair[2] += value;
    pairs.set(key, pair);
  }

  const assignments = pairs.size
    ? leiden(Graph.fromEdgeList(identities.length, [...pairs.values()]), {
        resolution,
        seed: 42,
      }).partition.assignments
    : identities.map((_, index) => index);

  const labels = new Map();
  return new Map(identities.map((identity, index) => {
    const group = assignments[index];
    if (!labels.has(group)) labels.set(group, `community_${labels.size + 1}`);
    return [identity, labels.get(group)];
  }));
}
