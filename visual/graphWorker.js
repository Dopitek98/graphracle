export function createGraphPositions(tableData, columnData) {
  const tableIndexes = new Map();
  const tableIndexesByName = new Map();
  for (let index = 0; index < tableData.length; index += 1) {
    const [identity, schema, name] = tableData[index];
    tableIndexes.set(identity, index);
    tableIndexesByName.set(JSON.stringify([schema, name]), index);
  }

  const columnGroups = new Int32Array(columnData.length);
  const columnsPerGroup = new Uint32Array(tableData.length + columnData.length);
  let groupCount = tableData.length;
  for (let index = 0; index < columnData.length; index += 1) {
    const [tableIdentity, schema, table] = columnData[index];
    let group = tableIndexes.get(tableIdentity);
    if (group === undefined) {
      group = tableIndexesByName.get(JSON.stringify([schema, table])) ?? groupCount++;
    }
    columnGroups[index] = group;
    columnsPerGroup[group] += 1;
  }

  let maxColumns = 0;
  for (let index = 0; index < groupCount; index += 1) {
    maxColumns = Math.max(maxColumns, columnsPerGroup[index]);
  }

  const columnsPerRow = Math.max(1, Math.ceil(Math.sqrt(maxColumns)));
  const tileWidth = Math.max(360, columnsPerRow * 96 + 80);
  const columnRows = Math.ceil(maxColumns / columnsPerRow);
  const tileHeight = Math.max(240, 96 + columnRows * 42);
  const gridColumns = Math.max(1, Math.ceil(Math.sqrt(groupCount)));
  const positions = new Float32Array((tableData.length + columnData.length) * 2);

  if (columnData.length === 0 && tableData.some((table) => table[3])) {
    const communities = Map.groupBy(tableData.keys(), (index) => tableData[index][3]);
    const sorted = [...communities].sort(([a], [b]) =>
      (a ?? "").localeCompare(b ?? "", "en", { numeric: true }),
    );
    const rowLimit = Math.max(6, Math.ceil(Math.sqrt(tableData.length) * 1.6));
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    for (const [, members] of sorted) {
      const width = Math.ceil(Math.sqrt(members.length));
      const height = Math.ceil(members.length / width);
      if (x && x + width > rowLimit) {
        x = 0;
        y += rowHeight + 1;
        rowHeight = 0;
      }
      members.forEach((index, offset) => {
        positions[index * 2] = (x + offset % width) * 170;
        positions[index * 2 + 1] = (y + Math.floor(offset / width)) * 80;
      });
      x += width + 1;
      rowHeight = Math.max(rowHeight, height);
    }
    return positions;
  }

  if (columnData.length > 0 && tableData.some((table) => table[3])) {
    const communities = Map.groupBy(
      tableData.keys(),
      (index) => tableData[index][3] ?? "",
    );
    const sorted = [...communities].sort(([a], [b]) =>
      a.localeCompare(b, "en", { numeric: true }),
    );
    const rowLimit = Math.max(6, Math.ceil(Math.sqrt(tableData.length) * 1.6));
    const tilePositions = new Array(groupCount);
    let tileX = 0;
    let tileY = 0;
    let rowHeight = 0;

    for (const [, members] of sorted) {
      const width = Math.ceil(Math.sqrt(members.length));
      const height = Math.ceil(members.length / width);
      if (tileX && tileX + width > rowLimit) {
        tileX = 0;
        tileY += rowHeight + 1;
        rowHeight = 0;
      }
      members.forEach((tableIndex, offset) => {
        const x = (tileX + offset % width) * tileWidth;
        const y = (tileY + Math.floor(offset / width)) * tileHeight;
        tilePositions[tableIndex] = { x, y };
        positions[tableIndex * 2] = x + tileWidth / 2;
        positions[tableIndex * 2 + 1] = y + 32;
      });
      tileX += width + 1;
      rowHeight = Math.max(rowHeight, height);
    }

    const orphanGroupCount = groupCount - tableData.length;
    const orphanColumns = Math.max(1, Math.ceil(Math.sqrt(orphanGroupCount)));
    const orphanStartY = tileY + rowHeight + 1;
    for (let group = tableData.length; group < groupCount; group += 1) {
      const offset = group - tableData.length;
      tilePositions[group] = {
        x: (offset % orphanColumns) * tileWidth,
        y: (orphanStartY + Math.floor(offset / orphanColumns)) * tileHeight,
      };
    }

    const nextColumnInGroup = new Uint32Array(groupCount);
    for (let index = 0; index < columnData.length; index += 1) {
      const group = columnGroups[index];
      const columnIndex = nextColumnInGroup[group];
      nextColumnInGroup[group] += 1;

      const gridColumn = columnIndex % columnsPerRow;
      const gridRow = Math.floor(columnIndex / columnsPerRow);
      const tile = tilePositions[group];
      const columnStartY = group < tableData.length ? 78 : 32;
      const columnStartX =
        (tileWidth - (Math.min(columnsPerGroup[group], columnsPerRow) - 1) * 96) / 2;
      const positionIndex = (tableData.length + index) * 2;
      positions[positionIndex] = tile.x + columnStartX + gridColumn * 96;
      positions[positionIndex + 1] = tile.y + columnStartY + gridRow * 42;
    }
    return positions;
  }

  for (let index = 0; index < tableData.length; index += 1) {
    const x = (index % gridColumns) * tileWidth + tileWidth / 2;
    const y = Math.floor(index / gridColumns) * tileHeight + 32;
    positions[index * 2] = x;
    positions[index * 2 + 1] = y;
  }

  const nextColumnInGroup = new Uint32Array(groupCount);
  for (let index = 0; index < columnData.length; index += 1) {
    const group = columnGroups[index];
    const columnIndex = nextColumnInGroup[group];
    nextColumnInGroup[group] += 1;

    const gridColumn = columnIndex % columnsPerRow;
    const gridRow = Math.floor(columnIndex / columnsPerRow);
    const groupX = (group % gridColumns) * tileWidth;
    const groupY = Math.floor(group / gridColumns) * tileHeight;
    const columnStartY = group < tableData.length ? 78 : 32;
    const columnStartX = (tileWidth - (Math.min(columnsPerGroup[group], columnsPerRow) - 1) * 96) / 2;
    const positionIndex = (tableData.length + index) * 2;
    positions[positionIndex] = groupX + columnStartX + gridColumn * 96;
    positions[positionIndex + 1] = groupY + columnStartY + gridRow * 42;
  }

  return positions;
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.addEventListener("message", ({ data }) => {
    try {
      const positions = createGraphPositions(data.tables, data.columns);
      self.postMessage({ id: data.id, positions }, [positions.buffer]);
    } catch (error) {
      self.postMessage({ id: data.id, error: error.message });
    }
  });
}
