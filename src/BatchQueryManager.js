import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { QueryExecutor } from "./QueryExecutor.js";

const resultsDirectory = fileURLToPath(new URL("../results/", import.meta.url));

export class BatchQueryManager {
  constructor(
    concurrencyLimit = 10,
    timeLimitMinutes = 10,
    progressIntervalSeconds = 5,
  ) {
    this.concurrencyLimit = concurrencyLimit;
    this.timeLimitMs = timeLimitMinutes * 60 * 1000;
    this.progressIntervalMs = progressIntervalSeconds * 1000;
    this.queries = [];
    this.startTime = null;
    this.progressInterval = null;
  }

  addQuery(sql, queryId, binds = []) {
    this.queries.push(new QueryExecutor(sql, queryId, 3, binds));
  }

  async executeAll() {
    this.startTime = Date.now();
    console.log(
      `\n🚀 Starting batch execution: ${this.queries.length} queries (concurrency: ${this.concurrencyLimit}, time limit: ${this.timeLimitMs / 60000} min)\n`,
    );

    this.startProgressReporting();

    try {
      const batches = [];
      for (let i = 0; i < this.queries.length; i += this.concurrencyLimit) {
        if (this.isTimeLimitExceeded()) {
          console.log("\n⏱️  Time limit reached. Stopping execution.");
          break;
        }

        const batch = this.queries.slice(i, i + this.concurrencyLimit);
        console.log(
          `\n📦 Executing batch ${Math.floor(i / this.concurrencyLimit) + 1}...`,
        );

        await Promise.allSettled(
          batch.map((q) => this.executeWithTimeCheck(q)),
        );
      }

      clearInterval(this.progressInterval);
      await this.persistResults();
      return this.getReport();
    } finally {
      clearInterval(this.progressInterval);
    }
  }

  async persistResults() {
    const currentTimestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-");
    const filePath = join(resultsDirectory, `${currentTimestamp}.txt`);
    const results = this.queries.map((query) => ({
      id: query.queryId,
      status: query.status,
      result: query.result,
      error: query.error?.message || null,
    }));

    await mkdir(resultsDirectory, { recursive: true });
    await writeFile(filePath, JSON.stringify(results, null, 2), "utf8");
    console.log(`\n💾 Query results saved to ${filePath}`);
  }

  async executeWithTimeCheck(query) {
    if (this.isTimeLimitExceeded()) {
      query.status = "cancelled";
      console.log(`⛔ Query ${query.queryId}: Cancelled (time limit reached)`);
      return;
    }
    return await query.execute();
  }

  startProgressReporting() {
    this.progressInterval = setInterval(() => {
      const elapsed = this.getElapsedTime();
      const remaining = Math.max(0, this.timeLimitMs - elapsed);
      const stats = this.getCurrentStats();

      console.log(
        `\n⏱️  [${this.formatTime(elapsed)} / ${this.formatTime(this.timeLimitMs)}] ` +
          `✅ ${stats.completed} | ❌ ${stats.failed} | ⏳ ${stats.pending} | ⛔ ${stats.cancelled}`,
      );
    }, this.progressIntervalMs);
  }

  isTimeLimitExceeded() {
    return this.getElapsedTime() >= this.timeLimitMs;
  }

  getElapsedTime() {
    return Date.now() - this.startTime;
  }

  formatTime(ms) {
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${minutes}m ${seconds}s`;
  }

  getCurrentStats() {
    return {
      total: this.queries.length,
      completed: this.queries.filter((q) => q.status === "completed").length,
      failed: this.queries.filter((q) => q.status === "failed").length,
      pending: this.queries.filter((q) => q.status === "pending").length,
      running: this.queries.filter((q) => q.status === "running").length,
      cancelled: this.queries.filter((q) => q.status === "cancelled").length,
    };
  }

  getReport() {
    const stats = this.getCurrentStats();
    const totalTime = this.getElapsedTime();

    return {
      summary: {
        totalExecutionTime: this.formatTime(totalTime),
        ...stats,
        successRate: ((stats.completed / stats.total) * 100).toFixed(2) + "%",
      },
      queries: this.queries.map((q) => ({
        id: q.queryId,
        status: q.status,
        attempts: q.attempts,
        error: q.error?.message || null,
      })),
    };
  }
}
