function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value, description) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${description} must be a non-empty string`);
  }
  return value;
}

function readIdentifier(tokens, index, description) {
  const token = tokens[index];
  if (!token || token.type !== "identifier") {
    throw new Error(`Malformed Oracle DDL: expected ${description}`);
  }
  return { value: token.value, next: index + 1 };
}

function tokenizeDdl(ddl) {
  const tokens = [];
  let index = 0;

  while (index < ddl.length) {
    const character = ddl[index];
    if (/\s/.test(character)) {
      index++;
      continue;
    }

    if (character === "-" && ddl[index + 1] === "-") {
      index += 2;
      while (index < ddl.length && ddl[index] !== "\n") index++;
      continue;
    }

    if (character === "/" && ddl[index + 1] === "*") {
      const end = ddl.indexOf("*/", index + 2);
      if (end === -1) {
        throw new Error("Malformed Oracle DDL: unterminated block comment");
      }
      index = end + 2;
      continue;
    }

    if (character === '"') {
      let value = "";
      index++;
      while (index < ddl.length) {
        if (ddl[index] === '"' && ddl[index + 1] === '"') {
          value += '"';
          index += 2;
        } else if (ddl[index] === '"') {
          index++;
          break;
        } else {
          value += ddl[index++];
        }
      }
      if (ddl[index - 1] !== '"') {
        throw new Error("Malformed Oracle DDL: unterminated quoted identifier");
      }
      tokens.push({ type: "identifier", value });
      continue;
    }

    if (character === "'") {
      index++;
      while (index < ddl.length) {
        if (ddl[index] === "'" && ddl[index + 1] === "'") {
          index += 2;
        } else if (ddl[index] === "'") {
          index++;
          break;
        } else {
          index++;
        }
      }
      if (ddl[index - 1] !== "'") {
        throw new Error("Malformed Oracle DDL: unterminated string literal");
      }
      tokens.push({ type: "string", value: "" });
      continue;
    }

    if (/[A-Za-z0-9_$#]/.test(character)) {
      const start = index++;
      while (index < ddl.length && /[A-Za-z0-9_$#]/.test(ddl[index])) {
        index++;
      }
      tokens.push({
        type: "identifier",
        value: ddl.slice(start, index).toUpperCase(),
      });
      continue;
    }

    tokens.push({ type: "symbol", value: character });
    index++;
  }

  return tokens;
}

function parseIdentifierList(tokens, openIndex, description) {
  if (tokens[openIndex]?.value !== "(") {
    throw new Error(`Malformed Oracle DDL: expected ${description} list`);
  }

  const values = [];
  let index = openIndex + 1;
  while (index < tokens.length) {
    const identifier = readIdentifier(tokens, index, `${description} name`);
    values.push(identifier.value);
    index = identifier.next;
    if (tokens[index]?.value === ")") {
      if (values.length === 0) {
        throw new Error(`Malformed Oracle DDL: empty ${description} list`);
      }
      return { values, next: index + 1 };
    }
    if (tokens[index]?.value !== ",") {
      throw new Error(`Malformed Oracle DDL: expected ',' in ${description} list`);
    }
    index++;
  }

  throw new Error(`Malformed Oracle DDL: unterminated ${description} list`);
}

function findCreateTable(tokens, schema, tableName) {
  for (let index = 0; index < tokens.length - 2; index++) {
    if (tokens[index].value !== "CREATE") {
      continue;
    }

    let tableIndex = index + 1;
    if (
      tokens[tableIndex]?.value === "GLOBAL" &&
      tokens[tableIndex + 1]?.value === "TEMPORARY"
    ) {
      tableIndex += 2;
    }
    if (tokens[tableIndex]?.value !== "TABLE") {
      continue;
    }

    let identifier = readIdentifier(tokens, tableIndex + 1, "table name");
    let ddlSchema = schema;
    let ddlTable = identifier.value;
    if (tokens[identifier.next]?.value === ".") {
      ddlSchema = identifier.value;
      identifier = readIdentifier(tokens, identifier.next + 1, "table name");
      ddlTable = identifier.value;
    }

    if (ddlSchema !== schema || ddlTable !== tableName) {
      throw new Error(
        `Oracle DDL target ${ddlSchema}.${ddlTable} does not match metadata ${schema}.${tableName}`,
      );
    }

    const openIndex = identifier.next;
    if (tokens[openIndex]?.value !== "(") {
      throw new Error(`Malformed Oracle DDL for ${schema}.${tableName}: missing columns`);
    }

    let depth = 1;
    const columnNames = [];
    let segmentStart = openIndex + 1;
    for (let cursor = segmentStart; cursor < tokens.length; cursor++) {
      if (tokens[cursor].value === "(") depth++;
      if (tokens[cursor].value === ")") {
        depth--;
        if (depth === 0) {
          const first = tokens[segmentStart];
          if (first?.type === "identifier" && ![
            "CONSTRAINT",
            "PRIMARY",
            "UNIQUE",
            "CHECK",
            "FOREIGN",
          ].includes(first.value)) {
            columnNames.push(first.value);
          }
          if (columnNames.length === 0) {
            throw new Error(`Malformed Oracle DDL for ${schema}.${tableName}: no columns`);
          }
          return new Set(columnNames);
        }
      }
      if (tokens[cursor].value === "," && depth === 1) {
        const first = tokens[segmentStart];
        if (first?.type === "identifier" && ![
          "CONSTRAINT",
          "PRIMARY",
          "UNIQUE",
          "CHECK",
          "FOREIGN",
        ].includes(first.value)) {
          columnNames.push(first.value);
        }
        segmentStart = cursor + 1;
      }
    }
    throw new Error(`Malformed Oracle DDL for ${schema}.${tableName}: unclosed columns`);
  }

  throw new Error(`Malformed Oracle DDL for ${schema}.${tableName}: CREATE TABLE not found`);
}

function readForeignKeys(tokens, sourceSchema, sourceTable, sourceColumns) {
  const foreignKeys = [];
  const constraintNames = new Set();

  for (let index = 0; index < tokens.length - 1; index++) {
    if (
      tokens[index].value !== "FOREIGN" ||
      tokens[index + 1].value !== "KEY"
    ) {
      continue;
    }

    const sourceList = parseIdentifierList(tokens, index + 2, "foreign key column");
    if (tokens[sourceList.next]?.value !== "REFERENCES") {
      throw new Error(
        `Malformed foreign key in ${sourceSchema}.${sourceTable}: REFERENCES clause missing`,
      );
    }

    let reference = readIdentifier(tokens, sourceList.next + 1, "referenced table");
    let targetSchema = sourceSchema;
    let targetTable = reference.value;
    if (tokens[reference.next]?.value === ".") {
      targetSchema = reference.value;
      reference = readIdentifier(tokens, reference.next + 1, "referenced table");
      targetTable = reference.value;
    }

    const targetList = parseIdentifierList(tokens, reference.next, "referenced column");
    if (sourceList.values.length !== targetList.values.length) {
      throw new Error(
        `Foreign key ${sourceSchema}.${sourceTable} has ${sourceList.values.length} source columns but ${targetList.values.length} referenced columns`,
      );
    }

    const constraintName =
      tokens[index - 2]?.value === "CONSTRAINT" &&
      tokens[index - 1]?.type === "identifier"
        ? tokens[index - 1].value
        : `UNNAMED_FK_${foreignKeys.length + 1}`;
    if (constraintNames.has(constraintName)) {
      throw new Error(
        `Duplicate foreign key constraint ${sourceSchema}.${sourceTable}.${constraintName}`,
      );
    }
    constraintNames.add(constraintName);

    for (const column of sourceList.values) {
      if (!sourceColumns.has(column)) {
        throw new Error(
          `Foreign key ${sourceSchema}.${sourceTable}.${constraintName} references missing source column ${column}`,
        );
      }
    }

    foreignKeys.push({
      sourceSchema,
      sourceTable,
      sourceColumns: sourceList.values,
      targetSchema,
      targetTable,
      targetColumns: targetList.values,
      constraintName,
      constraintIdentity: JSON.stringify([
        sourceSchema,
        sourceTable,
        constraintName,
      ]),
    });
  }

  return foreignKeys;
}

function parseDocument(value, queryId) {
  let document = value;
  if (typeof document === "string") {
    try {
      document = JSON.parse(document);
    } catch (error) {
      throw new Error(`Query ${queryId}: JSON_DOC is malformed: ${error.message}`);
    }
  }

  if (!isRecord(document)) {
    throw new Error(`Query ${queryId}: JSON_DOC must contain an object`);
  }

  const schema = requiredString(document.schema, `Query ${queryId}: schema`);
  if (!Array.isArray(document.tables)) {
    throw new Error(`Query ${queryId}: tables must be an array`);
  }

  return { schema, tables: document.tables };
}

export function buildGraphModel(queryResults, requestedSchema) {
  if (!Array.isArray(queryResults)) {
    throw new Error("Oracle query results must be an array");
  }

  let schema = requestedSchema;
  const tableMetadata = new Map();
  for (const [resultIndex, query] of queryResults.entries()) {
    const queryId = query?.id ?? `result ${resultIndex + 1}`;
    const rows = query?.result?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error(`Query ${queryId}: Oracle result contains no rows`);
    }

    for (const row of rows) {
      if (!isRecord(row) || !Object.hasOwn(row, "JSON_DOC")) {
        throw new Error(`Query ${queryId}: Oracle row is missing JSON_DOC`);
      }
      const document = parseDocument(row.JSON_DOC, queryId);
      if (schema && schema !== document.schema) {
        throw new Error(
          `Query ${queryId}: schema ${document.schema} does not match requested schema ${schema}`,
        );
      }
      schema = document.schema;

      for (const table of document.tables) {
        if (!isRecord(table)) {
          throw new Error(`Query ${queryId}: each table entry must be an object`);
        }
        const tableName = requiredString(table.tableName, `Query ${queryId}: tableName`);
        const ddl = requiredString(table.ddl, `Query ${queryId}: DDL for ${tableName}`);
        if (
          table.tableComment !== undefined &&
          table.tableComment !== null &&
          typeof table.tableComment !== "string"
        ) {
          throw new Error(`Query ${queryId}: tableComment for ${tableName} must be a string or null`);
        }
        if (!Array.isArray(table.columnComments)) {
          throw new Error(`Query ${queryId}: columnComments for ${tableName} must be an array`);
        }

        const commentMap = new Map();
        for (const comment of table.columnComments) {
          if (!isRecord(comment)) {
            throw new Error(`Query ${queryId}: column comment for ${tableName} must be an object`);
          }
          const columnName = requiredString(
            comment.columnName,
            `Query ${queryId}: columnName for ${tableName}`,
          );
          if (
            comment.comment !== undefined &&
            comment.comment !== null &&
            typeof comment.comment !== "string"
          ) {
            throw new Error(`Query ${queryId}: comment for ${tableName}.${columnName} must be a string or null`);
          }
          if (commentMap.has(columnName)) {
            throw new Error(`Query ${queryId}: duplicate column comment ${tableName}.${columnName}`);
          }
          commentMap.set(columnName, comment.comment);
        }

        const identity = JSON.stringify([schema, tableName]);
        if (tableMetadata.has(identity)) {
          throw new Error(`Duplicate table metadata for ${schema}.${tableName}`);
        }
        tableMetadata.set(identity, {
          schema,
          tableName,
          ddl,
          tableComment: table.tableComment,
          columnComments: commentMap,
          queryId,
        });
      }
    }
  }

  if (!schema) {
    throw new Error("Oracle result did not identify a schema");
  }

  const tables = [];
  const columns = [];
  const foreignKeys = [];
  const tableByIdentity = new Map();

  for (const metadata of tableMetadata.values()) {
    const tokens = tokenizeDdl(metadata.ddl);
    const ddlColumns = findCreateTable(tokens, metadata.schema, metadata.tableName);
    for (const name of metadata.columnComments.keys()) {
      if (!ddlColumns.has(name)) {
        throw new Error(
          `Column comment ${metadata.schema}.${metadata.tableName}.${name} does not match a DDL column`,
        );
      }
    }

    const tableIdentity = JSON.stringify([
      "Table",
      metadata.schema,
      metadata.tableName,
    ]);
    const tableNode = {
      identity: tableIdentity,
      schema: metadata.schema,
      name: metadata.tableName,
    };
    if (metadata.tableComment !== undefined && metadata.tableComment !== null) {
      tableNode.description = metadata.tableComment;
    }
    tables.push(tableNode);
    tableByIdentity.set(JSON.stringify([metadata.schema, metadata.tableName]), {
      identity: tableIdentity,
      columns: ddlColumns,
    });

    for (const columnName of ddlColumns) {
      const columnNode = {
        identity: JSON.stringify([
          "Column",
          metadata.schema,
          metadata.tableName,
          columnName,
        ]),
        schema: metadata.schema,
        table: metadata.tableName,
        name: columnName,
        tableIdentity,
      };
      const description = metadata.columnComments.get(columnName);
      if (description !== undefined && description !== null) {
        columnNode.description = description;
      }
      columns.push(columnNode);
    }

    foreignKeys.push(
      ...readForeignKeys(
        tokens,
        metadata.schema,
        metadata.tableName,
        ddlColumns,
      ),
    );
  }

  const unresolved = [];
  for (const foreignKey of foreignKeys) {
    const target = tableByIdentity.get(
      JSON.stringify([foreignKey.targetSchema, foreignKey.targetTable]),
    );
    if (!target) {
      unresolved.push(
        `${foreignKey.targetSchema}.${foreignKey.targetTable} (${foreignKey.targetColumns.join(", ")})`,
      );
      continue;
    }
    for (const columnName of foreignKey.targetColumns) {
      if (!target.columns.has(columnName)) {
        unresolved.push(
          `${foreignKey.targetSchema}.${foreignKey.targetTable}.${columnName}`,
        );
      }
    }
  }
  if (unresolved.length > 0) {
    throw new Error(
      `Unresolved foreign-key references: ${[...new Set(unresolved)].join("; ")}`,
    );
  }

  const columnByName = new Map(
    columns.map((column) => [
      JSON.stringify([column.schema, column.table, column.name]),
      column.identity,
    ]),
  );
  const edges = [];

  for (const column of columns) {
    edges.push({
      type: "column",
      identity: JSON.stringify(["column", column.tableIdentity, column.identity]),
      source: column.tableIdentity,
      target: column.identity,
      sourceSchema: schema,
      value: 1.5,
    });
  }

  for (const foreignKey of foreignKeys) {
    const constraintIdentity = foreignKey.constraintIdentity;
    for (let pairIndex = 0; pairIndex < foreignKey.sourceColumns.length; pairIndex++) {
      const source = columnByName.get(
        JSON.stringify([
          foreignKey.sourceSchema,
          foreignKey.sourceTable,
          foreignKey.sourceColumns[pairIndex],
        ]),
      );
      const target = columnByName.get(
        JSON.stringify([
          foreignKey.targetSchema,
          foreignKey.targetTable,
          foreignKey.targetColumns[pairIndex],
        ]),
      );
      const pairIdentity = JSON.stringify([constraintIdentity, pairIndex]);
      edges.push(
        {
          type: "foreign_key",
          identity: JSON.stringify([
            "foreign_key",
            pairIdentity,
            "forward",
            source,
            target,
          ]),
          source,
          target,
          sourceSchema: schema,
          constraintIdentity,
          value: 1,
        },
        {
          type: "foreign_key",
          identity: JSON.stringify([
            "foreign_key",
            pairIdentity,
            "reverse",
            target,
            source,
          ]),
          source: target,
          target: source,
          sourceSchema: schema,
          constraintIdentity,
          value: 1,
        },
      );
    }
  }

  return { schema, tables, columns, edges };
}
