import oracledb from "oracledb";
import dotenv from "dotenv";

dotenv.config();

async function materializeLobValues(value) {
  if (!value || typeof value !== "object") {
    return value;
  }

  if (
    typeof value.getData === "function" &&
    value.type !== undefined &&
    value.type !== null
  ) {
    return await value.getData();
  }

  if (Array.isArray(value)) {
    return await Promise.all(value.map(materializeLobValues));
  }

  if (Object.getPrototypeOf(value) === Object.prototype) {
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, nestedValue]) => [
        key,
        await materializeLobValues(nestedValue),
      ]),
    );
    return Object.fromEntries(entries);
  }

  return value;
}

async function initializeDatabase() {
  await oracledb.createPool({
    user: process.env.DB_ORACLE_USER,
    password: process.env.DB_ORACLE_PASSWORD,
    connectString: process.env.DB_ORACLE_CONNECT_STRING,
    poolMin: Number(process.env.DB_ORACLE_POOL_MIN ?? 2),
    poolMax: Number(process.env.DB_ORACLE_POOL_MAX ?? 10),
    poolIncrement: Number(process.env.DB_ORACLE_POOL_INCREMENT ?? 1),
  });

  console.log("Oracle 19c connection pool initialized");
}

async function executeQuery(sql, binds = [], options = {}) {
  let connection;

  try {
    connection = await oracledb.getConnection();

    const result = await connection.execute(sql, binds, {
      outFormat: oracledb.OUT_FORMAT_OBJECT,
      ...options,
    });

    if (result.rows) {
      result.rows = await materializeLobValues(result.rows);
    }

    delete result.metaData;
    return result;
  } finally {
    if (connection) {
      await connection.close();
    }
  }
}

async function closeDatabase() {
  await oracledb.getPool().close(10);
}

export { initializeDatabase, executeQuery, closeDatabase };
