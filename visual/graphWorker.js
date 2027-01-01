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

if (typeof self !== "undefined") {
  self.addEventListener("message", ({ data }) => {
    try {
      const positions = createGraphPositions(data.tables, data.columns);
      self.postMessage({ id: data.id, positions }, [positions.buffer]);
    } catch (error) {
      self.postMessage({ id: data.id, error: error.message });
    }
  });
}
