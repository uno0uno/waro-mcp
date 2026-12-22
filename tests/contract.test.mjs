import test from "node:test";
import assert from "node:assert/strict";
import { CONTRACTS, contractFor } from "../build/contracts.js";

const OPENAPI_URL = process.env.WARO_OPENAPI_URL ?? "https://api.warocol.com/openapi.json";

test("every contract path+method exists in /openapi.json", async () => {
  const res = await fetch(OPENAPI_URL, { signal: AbortSignal.timeout(20000) });
  assert.equal(res.ok, true, `openapi fetch failed: HTTP ${res.status}`);
  const spec = await res.json();
  assert.ok(spec && typeof spec === "object" && spec.paths, "openapi.json missing paths");

  const missing = [];
  for (const contract of CONTRACTS) {
    const pathItem = spec.paths[contract.path];
    const op = pathItem?.[contract.method.toLowerCase()];
    if (!op) missing.push(`${contract.method} ${contract.path} (${contract.command})`);
  }
  assert.deepEqual(missing, [], `contracts missing from openapi.json: ${missing.join(", ")}`);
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
