import assert from "node:assert/strict";
import test from "node:test";
import { createQueryAnalyzer } from "../src/retrieve/analyzeQuery.js";

test("analyzeQuery skips Oracle and review when post-analysis is disabled", async () => {
  const analyzeQuery = createQueryAnalyzer({
    isEnabled: () => false,
    queryRunner: async () => {
      assert.fail("query runner should not be called");
    },
  });

  assert.deepEqual(
    await analyzeQuery({ question: "Show employees", sqlQuery: "SELECT * FROM employees" }),
    {},
  );
});

test("analyzeQuery samples five rows and omits the reason for sufficient results", async () => {
  const allRows = Array.from({ length: 7 }, (_, index) => ({ ID: index + 1 }));
  let executedSql;
  let executionOptions;
  let reviewPrompt;
  const analyzeQuery = createQueryAnalyzer({
    isEnabled: () => true,
    queryRunner: async (sql, options) => {
      executedSql = sql;
      executionOptions = options;
      return { rows: allRows };
    },
    reviewer: {
      invoke: async ({ messages }) => {
        reviewPrompt = messages[0].content;
        return {
          structuredResponse: { sufficient: true, reason: "The query answers the question." },
        };
      },
    },
  });

  const sqlQuery = `WITH employee_data AS (
  SELECT e.employee_id, e.first_name
  FROM employees e
  JOIN departments d ON d.department_id = e.department_id
)
SELECT employee_id, first_name FROM employee_data
UNION ALL
SELECT employee_id, first_name FROM former_employees
FETCH FIRST 100 ROWS ONLY`;
  const result = await analyzeQuery({ question: "Show employees", sqlQuery });

  assert.equal(executedSql, sqlQuery);
  assert.deepEqual(executionOptions, { maxRows: 5 });
  assert.match(reviewPrompt, /User question:\nShow employees/);
  assert.deepEqual(result.queryRows, allRows.slice(0, 5));
  assert.deepEqual(result.queryAnalysis, { sufficient: true });
});

test("analyzeQuery returns the review reason when results are insufficient", async () => {
  const reason = "The query does not include the requested salary.";
  const analyzeQuery = createQueryAnalyzer({
    isEnabled: () => true,
    queryRunner: async () => ({ rows: [{ FIRST_NAME: "Ada" }] }),
    reviewer: {
      invoke: async () => ({
        structuredResponse: { sufficient: false, reason },
      }),
    },
  });

  assert.deepEqual(
    await analyzeQuery({
      question: "Show each employee's salary",
      sqlQuery: "SELECT first_name FROM employees",
    }),
    {
      queryRows: [{ FIRST_NAME: "Ada" }],
      queryAnalysis: { sufficient: false, reason },
    },
  );
});
