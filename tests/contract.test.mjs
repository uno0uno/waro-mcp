import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONTRACTS, contractFor } from "../build/contracts.js";

const OPENAPI_URL = process.env.WARO_OPENAPI_URL;

async function loadSpec() {
  if (OPENAPI_URL) {
    const res = await fetch(OPENAPI_URL, { signal: AbortSignal.timeout(20000) });
    assert.equal(res.ok, true, `openapi fetch failed: HTTP ${res.status}`);
    return res.json();
  }
  const fixture = readFileSync(new URL("./fixtures/openapi.json", import.meta.url), "utf-8");
  return JSON.parse(fixture);
}

test("every contract path+method exists in OpenAPI spec (cached fixture or WARO_OPENAPI_URL override)", async () => {
  const spec = await loadSpec();
  assert.ok(spec && typeof spec === "object" && spec.paths, "openapi missing paths");

  const missing = [];
  for (const contract of CONTRACTS) {
    const pathItem = spec.paths[contract.path];
    const op = pathItem?.[contract.method.toLowerCase()];
    if (!op) missing.push(`${contract.method} ${contract.path} (${contract.command})`);
  }
  assert.deepEqual(missing, [], `contracts missing from openapi spec: ${missing.join(", ")}`);
});

test("broken waros customer contract is replaced by summary + history", () => {
  assert.equal(contractFor("waros customer"), undefined);
  assert.equal(CONTRACTS.some((c) => c.path === "/v1/waros/customer"), false);

  const summary = contractFor("waros customer-summary");
  assert.ok(summary);
  assert.equal(summary.method, "POST");
  assert.equal(summary.path, "/v1/waros/customer-summary");

  const history = contractFor("waros customer-history");
  assert.ok(history);
  assert.equal(history.method, "POST");
  assert.equal(history.path, "/v1/waros/customer-history");
  assert.equal(history.rowPath, "transactions");
});

test("queries contracts match backend response shapes", () => {
  const schema = contractFor("queries schema");
  assert.ok(schema);
  assert.equal(schema.shape, "nested_rows");
  assert.equal(schema.rowPath, "data.datasets");

  const run = contractFor("queries run");
  assert.ok(run);
  assert.equal(run.shape, "query_rows");
});

test("analytics contracts match backend response shapes", () => {
  const foodCost = contractFor("analytics food-cost");
  assert.ok(foodCost);
  assert.equal(foodCost.shape, "data_object");

  const dataQuality = contractFor("analytics data-quality");
  assert.ok(dataQuality);
  assert.equal(dataQuality.shape, "nested_rows");
  assert.equal(dataQuality.rowPath, "data.alerts");

  const rfm = contractFor("analytics rfm");
  assert.ok(rfm);
  assert.equal(rfm.shape, "nested_rows");
  assert.equal(rfm.rowPath, "data.customers");

  const churn = contractFor("analytics churn-risk");
  assert.ok(churn);
  assert.equal(churn.shape, "top_level_rows");
  assert.equal(churn.rowPath, "customers");

  const cohort = contractFor("analytics cohort");
  assert.ok(cohort);
  assert.equal(cohort.shape, "top_level_rows");
  assert.equal(cohort.rowPath, "cohorts");

  const waros = contractFor("analytics waros");
  assert.ok(waros);
  assert.equal(waros.shape, "top_level_rows");
  assert.equal(waros.rowPath, "groups");

  const financial = contractFor("financial products");
  assert.ok(financial);
  assert.equal(financial.shape, "top_level_rows");
  assert.equal(financial.rowPath, "products");
});
