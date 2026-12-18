import { executeQuery } from "../config/oracleDatabase.js";

export async function getTableNames(schemaName) {
  return await executeQuery(`
SELECT TABLE_NAME
FROM ALL_TABLES
WHERE OWNER = UPPER('${schemaName}')
ORDER BY TABLE_NAME
  `);
}
