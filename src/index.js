import dotenv from "dotenv";
dotenv.config();

import {
  initializeDatabase as initializeOracleDatabase,
  closeDatabase as closeOracleDatabase,
} from "./config/oracleDatabase.js";
import {
  initializeDatabase as initializeAgeDatabase,
  closeDatabase as closeAgeDatabase,
} from "./config/postgresAgeDatabase.js";
import { firstStageImport } from "./import/firstStageImport.js";
import { secondStageImport } from "./import/secondStageImport.js";
import { thirdStageImport } from "./import/thirdStageImport.js";
import { fourthStageImport } from "./import/fourthStageImport.js";
import { oracleTypeConversions } from "./converter/oraclePossibleConversions.js";

let oracleInitialized = false;
let ageInitialized = false;

try {
  await initializeOracleDatabase();
  oracleInitialized = true;
  console.log("✅ Database initialized successfully");

  await initializeAgeDatabase();
  ageInitialized = true;

  const { report } = await firstStageImport("HR");

  // Final report
  console.log("\n" + "=".repeat(60));
  console.log("📊 EXECUTION REPORT");
  console.log("=".repeat(60));
  console.log(JSON.stringify(report, null, 2));

  console.log("\n✅ First stage import completed successfully");

  await secondStageImport("HR");
  console.log("\n✅ Second stage import completed successfully");

  await thirdStageImport();
  console.log("\n✅ Third stage import completed successfully");

  await fourthStageImport();
  console.log("\n✅ Fourth stage import completed successfully");

  console.log(oracleTypeConversions);
} catch (error) {
  console.error("❌ Error:", error);
  process.exitCode = 1;
} finally {
  let closeFailed = false;
  if (ageInitialized) {
    try {
      await closeAgeDatabase();
    } catch (error) {
      console.error("❌ Failed to close PostgreSQL AGE connection:", error);
      process.exitCode = 1;
      closeFailed = true;
    }
  }
  if (oracleInitialized) {
    try {
      await closeOracleDatabase();
    } catch (error) {
      console.error("❌ Failed to close Oracle connection:", error);
      process.exitCode = 1;
      closeFailed = true;
    }
  }
  if (!closeFailed) {
    console.log("\n✅ Database connections closed");
  }
}
