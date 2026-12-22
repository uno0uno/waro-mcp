import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWaroServer } from "../build/server.js";

const PROFILE_ID = "123e4567-e89b-12d3-a456-426614174000";

async function withServer(callback) {
  const requests = [];
  const api = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8");
      requests.push({ url: req.url, body: raw ? JSON.parse(raw) : undefined });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        success: true,
        data: [{ id: "o1", status: "completed", totalAmount: 100, customer: "Ana", secret: "leak" }],
        pagination: { limit: 1, offset: 0, total: 1, hasMore: false },
        meta: {},
      }));
    });
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const { port } = api.address();
  const server = createWaroServer(() => ({ apiUrl: `http://127.0.0.1:${port}`, apiKey: "test-key" }));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "waro-mcp-test", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    await callback({ client, requests });
  } finally {
    await client.close();
    await server.close();
    await new Promise((resolve) => api.close(resolve));
  }
}

function parseResult(result) {
  const text = result.content?.[0]?.text ?? "{}";
  return JSON.parse(text);
}

test("tool list exposes 27 tools, new waros tools and no dead 'all' param", async () => {
  await withServer(async ({ client }) => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 27);
    const names = tools.map((t) => t.name);
    assert.equal(names.includes("waros_customer"), false);
    assert.ok(names.includes("waros_customer_summary"));
    assert.ok(names.includes("waros_customer_history"));
    assert.ok(names.includes("queries_run"));

    const salesList = tools.find((t) => t.name === "sales_list");
    const customersList = tools.find((t) => t.name === "customers_list");
    assert.equal("all" in salesList.inputSchema.properties, false);
    assert.equal("all" in customersList.inputSchema.properties, false);

    const summary = tools.find((t) => t.name === "waros_customer_summary");
    assert.ok("profile_id" in summary.inputSchema.properties);
    const history = tools.find((t) => t.name === "waros_customer_history");
    for (const key of ["profile_id", "limit", "offset", "transaction_type"]) {
      assert.ok(key in history.inputSchema.properties, `missing ${key}`);
    }
  });
});

test("new params are forwarded with exact API body keys", async () => {
  const cases = [
    {
      tool: "sales_metrics",
      args: { compare_from: "2026-01-01", compare_date_to: "2026-01-31", compare_to: "custom" },
      path: "/v1/sales/metrics",
      body: { compareFrom: "2026-01-01", compareDateTo: "2026-01-31", compareTo: "custom" },
    },
    {
      tool: "customers_metrics",
      args: { group_by: "month", compare_to: "custom", compare_from: "2026-01-01", compare_date_to: "2026-01-31", timezone: "America/Mexico_City" },
      path: "/v1/customers/metrics",
      body: { groupBy: "month", compareTo: "custom", compareFrom: "2026-01-01", compareDateTo: "2026-01-31", timezone: "America/Mexico_City" },
    },
    {
      tool: "analytics_food_cost",
      args: { compare_to: "previous_year", compare_from: "2025-01-01", compare_date_to: "2025-12-31" },
      path: "/v1/analytics/food-cost",
      body: { compareTo: "previous_year", compareFrom: "2025-01-01", compareDateTo: "2025-12-31" },
    },
    {
      tool: "analytics_cohort",
      args: { period: "monthly", periods: 12, timezone: "America/Bogota" },
      path: "/v1/analytics/cohort",
      body: { period: "monthly", periods: 12, timezone: "America/Bogota" },
    },
    {
      tool: "analytics_rfm",
      args: { segments: 4, timezone: "America/Bogota" },
      path: "/v1/analytics/rfm",
      body: { segments: 4, timezone: "America/Bogota" },
    },
    {
      tool: "analytics_churn_risk",
      args: { threshold_multiplier: 2.5, min_orders: 4, offset: 10 },
      path: "/v1/analytics/churn-risk",
      body: { threshold_multiplier: 2.5, min_orders: 4, offset: 10 },
    },
    {
      tool: "financial_products",
      args: { period: 90, category: "Postres", min_margin: 30, sort_by: "revenue" },
      path: "/v1/financial/products",
      body: { period: 90, category: "Postres", minMargin: 30, sortBy: "revenue" },
    },
    {
      tool: "analytics_menu",
      args: { limit: 25 },
      path: "/v1/analytics/menu-analysis",
      body: { limit: 25 },
    },
  ];

  await withServer(async ({ client, requests }) => {
    for (const c of cases) {
      requests.length = 0;
      const result = await client.callTool({ name: c.tool, arguments: c.args });
      assert.notEqual(result.isError, true, `${c.tool} returned error: ${JSON.stringify(result)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      assert.equal(requests[0].url, c.path, `${c.tool} path`);
      for (const [key, value] of Object.entries(c.body)) {
        assert.deepEqual(requests[0].body[key], value, `${c.tool} body.${key}`);
      }
    }
  });
});

test("waros customer summary/history forward profileId and pagination params", async () => {
  await withServer(async ({ client, requests }) => {
    let res = await client.callTool({ name: "waros_customer_summary", arguments: { profile_id: PROFILE_ID } });
    assert.notEqual(res.isError, true);
    assert.equal(requests[0].url, "/v1/waros/customer-summary");
    assert.deepEqual(requests[0].body, { profileId: PROFILE_ID });

    requests.length = 0;
    res = await client.callTool({
      name: "waros_customer_history",
      arguments: { profile_id: PROFILE_ID, limit: 10, offset: 5, transaction_type: "earned" },
    });
    assert.notEqual(res.isError, true);
    assert.equal(requests[0].url, "/v1/waros/customer-history");
    assert.deepEqual(requests[0].body, {
      profileId: PROFILE_ID,
      limit: 10,
      offset: 5,
      transactionType: "earned",
    });
  });
});

test("fields trims rows end-to-end and unknown fields fail validation", async () => {
  await withServer(async ({ client }) => {
    const ok = await client.callTool({ name: "sales_list", arguments: { fields: "id,status" } });
    assert.notEqual(ok.isError, true);
    const env = parseResult(ok);
    assert.deepEqual(env.applied_fields, ["id", "status"]);
    assert.deepEqual(env.rows, [{ id: "o1", status: "completed" }]);
    assert.equal(JSON.stringify(env).includes("secret"), false);

    const bad = await client.callTool({ name: "sales_list", arguments: { fields: "id,bogus" } });
    assert.equal(bad.isError, true);
    const err = parseResult(bad);
    assert.equal(err.ok, false);
    assert.equal(err.error.kind, "validation");
    assert.match(err.error.message, /unknown field 'bogus'/);
  });
});

test("waros_estimate forwards totalAmount (backend contract)", async () => {
  await withServer(async ({ client, requests }) => {
    const res = await client.callTool({ name: "waros_estimate", arguments: { total: 85000 } });
    assert.notEqual(res.isError, true, `waros_estimate returned error: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/waros/estimate");
    assert.deepEqual(requests[0].body, { totalAmount: 85000 });
  });
});

test("customers_orders caps limit at 100", async () => {
  await withServer(async ({ client, requests }) => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "customers_orders");
    assert.equal(tool.inputSchema.properties.limit.maximum, 100);

    requests.length = 0;
    const bad = await client.callTool({ name: "customers_orders", arguments: { customer_id: PROFILE_ID, limit: 101 } });
    assert.equal(bad.isError, true);
    assert.equal(requests.length, 0);

    const ok = await client.callTool({ name: "customers_orders", arguments: { customer_id: PROFILE_ID, limit: 100 } });
    assert.notEqual(ok.isError, true, `customers_orders returned error: ${JSON.stringify(ok)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/customers/orders");
    assert.equal(requests[0].body.limit, 100);
  });
});

test("dry_run still validates fields before returning", async () => {
  await withServer(async ({ client, requests }) => {
    const bad = await client.callTool({ name: "sales_list", arguments: { fields: "id,bogus", dry_run: true } });
    assert.equal(bad.isError, true);
    const err = parseResult(bad);
    assert.equal(err.ok, false);
    assert.equal(err.error.kind, "validation");
    assert.match(err.error.message, /unknown field 'bogus'/);
    assert.equal(requests.length, 0);

    const badMetrics = await client.callTool({
      name: "customers_metrics",
      arguments: { fields: "summary,bogus", dry_run: true },
    });
    assert.equal(badMetrics.isError, true);
    assert.equal(parseResult(badMetrics).error.kind, "validation");
    assert.equal(requests.length, 0);

    const ok = await client.callTool({ name: "sales_list", arguments: { fields: "id,status", dry_run: true } });
    assert.notEqual(ok.isError, true);
    assert.equal(parseResult(ok).dry_run, true);
    assert.equal(requests.length, 0);
  });
});
