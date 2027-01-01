export function communityColor(community) {
  const match = /^community_(\d+)$/.exec(community);
  if (!match) return undefined;
  const index = Number(match[1]) - 1;
  const hue = Math.round((index * 137.508) % 360);
  const lightness = 57 + (index % 3) * 7;
  return `hsl(${hue}, 75%, ${lightness}%)`;
}

export function updateCommunityFilter(select, tables) {
  const counts = new Map();
  for (const { community } of tables) {
    if (community) counts.set(community, (counts.get(community) ?? 0) + 1);
  }
  const all = new Option(`All communities (${counts.size})`, "");
  const ids = [...counts.keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  select.replaceChildren(all, ...ids.map((id) => new Option(`${id} (${counts.get(id)})`, id)));
  select.closest("label").hidden = counts.size === 0;
  return counts.size;
}
