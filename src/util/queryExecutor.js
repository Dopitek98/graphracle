import { executeQuery } from "../config/oracleDatabase.js";

export class QueryExecutor {
  constructor(sql, queryId, maxRetries = 3, binds = []) {
    this.sql = sql;
    this.binds = binds;
    this.queryId = queryId;
    this.maxRetries = maxRetries;
    this.status = "pending";
    this.result = null;
    this.error = null;
    this.attempts = 0;
  }

  async execute() {
    this.status = "running";
    this.attempts = 0;

    while (this.attempts < this.maxRetries) {
      this.attempts++;
      try {
        const result = await executeQuery(this.sql, this.binds);
        this.result = result;
        this.status = "completed";
        return result;
      } catch (error) {
        this.error = error;
        if (this.attempts < this.maxRetries) {
          console.log(
            `  ⟳ Query ${this.queryId}: Retry ${this.attempts}/${this.maxRetries - 1}...`,
          );
          await this.delay(1000 * this.attempts);
        } else {
          this.status = "failed";
          return null;
        }
      }
    }
  }

  delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
