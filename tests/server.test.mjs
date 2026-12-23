import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWaroServer } from "../build/server.js";

const PROFILE_ID = "123e4567-e89b-12d3-a456-426614174000";

const AGENT_MENU_LIST_PATHS = new Set([
  "/v1/agent/menu/products",
  "/v1/agent/menu/modifier-groups",
  "/v1/agent/menu/recipe-bases",
]);

async function withServer(callback) {
  const requests = [];
  const api = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8");
      requests.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : undefined });
      const url = new URL(req.url, "http://localhost");
      let body;
      if (req.method === "GET" && AGENT_MENU_LIST_PATHS.has(url.pathname)) {
        body = {
          success: true,
          data: [{ id: "m1", name: "Producto", price: 12000, is_available: true }],
          meta: {
            tenantId: "tenant-1",
            tokenId: "token-1",
            total: 50,
            page: Number(url.searchParams.get("page") ?? 1),
            limit: Number(url.searchParams.get("limit") ?? 50),
          },
        };
      } else {
        body = {
          success: true,
          data: [{ id: "o1", status: "completed", totalAmount: 100, customer: "Ana", secret: "leak" }],
          pagination: { limit: 1, offset: 0, total: 1, hasMore: false },
          meta: {},
        };
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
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

async function withApiResponder(responder, callback) {
  const requests = [];
  const api = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8");
      const reqInfo = { method: req.method, url: req.url, body: raw ? JSON.parse(raw) : undefined };
      requests.push(reqInfo);
      const { status, body } = responder(reqInfo);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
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

test("tool list exposes 55 tools, batch 2 tools and no dead 'all' param", async () => {
  await withServer(async ({ client }) => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 55);
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("metrics_overview"));
    assert.equal(names.includes("waros_customer"), false);
    assert.ok(names.includes("waros_customer_summary"));
    assert.ok(names.includes("waros_customer_history"));
    assert.ok(names.includes("queries_run"));
    for (const name of [
      "inventory_stock",
      "inventory_movements",
      "purchases_direct",
      "suppliers_list",
      "restaurant_profile",
      "menu_public",
      "product_detail",
      "menu_product_get",
      "menu_product_stats",
      "menu_modifier_group_get",
      "menu_modifier_group_stats",
      "menu_recipe_base_get",
    ]) {
      assert.ok(names.includes(name), `missing ${name}`);
    }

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
    {
      tool: "inventory_stock",
      args: {
        limit: 10,
        offset: 5,
        search: "papa",
        status_filter: "low",
        category: "Aceites",
        unit: "gr",
        sort_field: "ingredient_name",
        sort_direction: "asc",
      },
      path: "/v1/inventory/stock",
      body: {
        limit: 10,
        offset: 5,
        search: "papa",
        statusFilter: "low",
        category: "Aceites",
        unit: "gr",
        sortField: "ingredient_name",
        sortDirection: "asc",
      },
    },
    {
      tool: "inventory_movements",
      args: {
        limit: 5,
        offset: 2,
        ingredient_id: PROFILE_ID,
        movement_type: "consumption",
        quantity_direction: "negative",
        start_date: "2026-12-01",
        end_date: "2026-12-22",
      },
      path: "/v1/inventory/movements",
      body: {
        limit: 5,
        offset: 2,
        ingredientId: PROFILE_ID,
        movementType: "consumption",
        quantityDirection: "negative",
        startDate: "2026-12-01",
        endDate: "2026-12-22",
      },
    },
    {
      tool: "purchases_direct",
      args: {
        page: 2,
        limit: 10,
        search: "WR-CD",
        status: "paid",
        supplier_id: PROFILE_ID,
        date_filter: "1_month",
      },
      path: "/v1/purchases/direct",
      body: {
        page: 2,
        limit: 10,
        search: "WR-CD",
        status: "paid",
        supplierId: PROFILE_ID,
        dateFilter: "1_month",
      },
    },
    {
      tool: "suppliers_list",
      args: {
        page: 2,
        limit: 10,
        search: "Pollo",
        search_field: "name",
        is_active: true,
        payment_terms: "contado",
      },
      path: "/v1/suppliers",
      body: {
        page: 2,
        limit: 10,
        search: "Pollo",
        searchField: "name",
        isActive: true,
        paymentTerms: "contado",
      },
    },
    {
      tool: "metrics_overview",
      args: {
        date_from: "2026-12-01",
        date_to: "2026-12-07",
        compare_from: "2026-11-24",
        compare_to: "2026-11-30",
        timezone: "America/Bogota",
      },
      path: "/v1/agent/metrics/overview",
      body: {
        dateFrom: "2026-12-01",
        dateTo: "2026-12-07",
        compareFrom: "2026-11-24",
        compareTo: "2026-11-30",
        timezone: "America/Bogota",
      },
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

test("menu list filters are forwarded with exact API query keys", async () => {
  const cases = [
    {
      tool: "menu_products",
      args: {
        page: 2,
        limit: 25,
        search: "pizza",
        category_id: PROFILE_ID,
        is_available: true,
        is_resale: false,
        is_combo: true,
        station_id: PROFILE_ID,
        is_available_online: true,
        is_available_table_qr: false,
        has_recipe: true,
        include_all_types: true,
        sort: "price_desc",
      },
      path: "/v1/agent/menu/products",
      query: {
        page: "2",
        limit: "25",
        search: "pizza",
        category_id: PROFILE_ID,
        is_available: "true",
        is_resale: "false",
        is_combo: "true",
        station_id: PROFILE_ID,
        is_available_online: "true",
        is_available_table_qr: "false",
        has_recipe: "true",
        include_all_types: "true",
        sort: "price_desc",
      },
    },
    {
      tool: "menu_modifiers",
      args: { page: 3, limit: 10, search: "salsa", product_id: PROFILE_ID, is_required: true, estado: "activo" },
      path: "/v1/agent/menu/modifier-groups",
      query: { page: "3", limit: "10", search: "salsa", product_id: PROFILE_ID, is_required: "true", estado: "activo" },
    },
    {
      tool: "menu_recipes",
      args: { page: 2, limit: 20, search: "masa", is_active: true, include_ingredients: true },
      path: "/v1/agent/menu/recipe-bases",
      query: { page: "2", limit: "20", search: "masa", is_active: "true", include_ingredients: "true" },
    },
  ];

  await withServer(async ({ client, requests }) => {
    for (const c of cases) {
      requests.length = 0;
      const res = await client.callTool({ name: c.tool, arguments: c.args });
      assert.notEqual(res.isError, true, `${c.tool} failed: ${JSON.stringify(res)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      const url = new URL(requests[0].url, "http://localhost");
      assert.equal(url.pathname, c.path, `${c.tool} path`);
      assert.equal(url.searchParams.size, Object.keys(c.query).length, `${c.tool} exact query keys`);
      for (const [key, value] of Object.entries(c.query)) {
        assert.equal(url.searchParams.get(key), value, `${c.tool} query.${key}`);
      }
      const env = parseResult(res);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.method, "GET");
      assert.equal(env.path, c.path);
      assert.equal(env.scope, "menu:read");
      assert.deepEqual(env.rows, [{ id: "m1", name: "Producto", price: 12000, is_available: true }]);
      const page = Number(c.query.page);
      const limit = Number(c.query.limit);
      assert.deepEqual(env.pagination, { limit, page, total: 50, hasMore: page * limit < 50 });
      assert.equal(env.rows.length, 1);
      assert.equal(env.data, null);

      requests.length = 0;
      const dry = await client.callTool({ name: c.tool, arguments: { ...c.args, dry_run: true } });
      assert.notEqual(dry.isError, true, `${c.tool} dry_run failed: ${JSON.stringify(dry)}`);
      const dryOut = parseResult(dry);
      assert.equal(dryOut.dry_run, true);
      assert.equal(dryOut.method, "GET");
      const dryUrl = new URL(dryOut.path, "http://localhost");
      assert.equal(dryUrl.pathname, c.path);
      assert.equal(dryUrl.searchParams.size, Object.keys(c.query).length);
      for (const [key, value] of Object.entries(c.query)) {
        assert.equal(dryUrl.searchParams.get(key), value, `${c.tool} dry_run query.${key}`);
      }
      assert.equal(requests.length, 0, `${c.tool} dry_run should make no request`);
    }
  });
});

test("menu list filters reject invalid UUID args without API call", async () => {
  await withServer(async ({ client, requests }) => {
    for (const [tool, args] of [
      ["menu_products", { category_id: "nope" }],
      ["menu_products", { station_id: "nope" }],
      ["menu_modifiers", { product_id: "nope" }],
    ]) {
      const res = await client.callTool({ name: tool, arguments: args });
      assert.equal(res.isError, true, `${tool} should reject ${JSON.stringify(args)}`);
      assert.equal(parseResult(res).error.kind, "validation");
    }
    assert.equal(requests.length, 0);
  });
});

test("menu read get/stats tools use exact paths, menu:read scope and validate UUIDs before API call", async () => {
  await withServer(async ({ client, requests }) => {
    const { tools } = await client.listTools();
    const cases = [
      { tool: "menu_product_get", args: { product_id: PROFILE_ID }, path: `/v1/agent/menu/products/${PROFILE_ID}`, invalidArgs: [{ product_id: "not-a-uuid" }] },
      { tool: "menu_modifier_group_get", args: { group_id: PROFILE_ID }, path: `/v1/agent/menu/modifier-groups/${PROFILE_ID}`, invalidArgs: [{ group_id: "not-a-uuid" }] },
      { tool: "menu_recipe_base_get", args: { recipe_base_id: PROFILE_ID }, path: `/v1/agent/menu/recipe-bases/${PROFILE_ID}`, invalidArgs: [{ recipe_base_id: "not-a-uuid" }] },
      { tool: "menu_product_stats", args: {}, path: "/v1/agent/menu/products/stats", invalidArgs: [] },
      { tool: "menu_modifier_group_stats", args: {}, path: "/v1/agent/menu/modifier-groups/stats/summary", invalidArgs: [] },
    ];

    for (const c of cases) {
      const tool = tools.find((t) => t.name === c.tool);
      assert.ok(tool, `missing tool ${c.tool}`);
      assert.equal(tool.annotations?.readOnlyHint, true, `${c.tool} readOnlyHint`);

      if (c.invalidArgs.length) {
        requests.length = 0;
        const missing = await client.callTool({ name: c.tool, arguments: {} });
        assert.equal(missing.isError, true, `${c.tool} should reject missing UUID`);
        assert.equal(requests.length, 0, `${c.tool} should make no API call when UUID is missing`);
      }

      for (const badArgs of c.invalidArgs) {
        requests.length = 0;
        const bad = await client.callTool({ name: c.tool, arguments: badArgs });
        assert.equal(bad.isError, true, `${c.tool} should reject ${JSON.stringify(badArgs)}`);
        const err = parseResult(bad);
        assert.equal(err.schema_version, "waro.agent.v1");
        assert.equal(err.ok, false);
        assert.equal(err.error.kind, "validation");
        assert.equal(requests.length, 0, `${c.tool} should make no API call on validation error`);
      }

      requests.length = 0;
      const res = await client.callTool({ name: c.tool, arguments: c.args });
      assert.notEqual(res.isError, true, `${c.tool} failed: ${JSON.stringify(res)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      assert.equal(requests[0].method, "GET", `${c.tool} method`);
      assert.equal(requests[0].url, c.path, `${c.tool} path`);
      const env = parseResult(res);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.ok, true);
      assert.equal(env.command, c.tool.replace(/_/g, " "));
      assert.equal(env.scope, "menu:read");
      assert.equal(env.method, "GET");

      requests.length = 0;
      const dry = await client.callTool({ name: c.tool, arguments: { ...c.args, dry_run: true } });
      assert.notEqual(dry.isError, true, `${c.tool} dry_run failed: ${JSON.stringify(dry)}`);
      const out = parseResult(dry);
      assert.equal(out.dry_run, true);
      assert.equal(out.path, c.path);
      assert.equal(requests.length, 0, `${c.tool} dry_run should make no API call`);
    }
  });
});

test("menu_product_create without category_id returns clear required message", async () => {
  await withServer(async ({ client, requests }) => {
    const missing = await client.callTool({ name: "menu_product_create", arguments: { name: "Pizza", price: 12000 } });
    assert.equal(missing.isError, true);
    const env = parseResult(missing);
    assert.equal(env.schema_version, "waro.agent.v1");
    assert.equal(env.error.kind, "validation");
    assert.equal(env.error.message, "category_id is required on create");
    assert.equal(requests.length, 0);

    const invalid = await client.callTool({ name: "menu_product_create", arguments: { name: "Pizza", price: 12000, category_id: "nope" } });
    assert.equal(invalid.isError, true);
    const invalidEnv = parseResult(invalid);
    assert.equal(invalidEnv.error.kind, "validation");
    assert.match(invalidEnv.error.message, /expected UUID format/);
    assert.equal(requests.length, 0);
  });
});

test("menu list tools reject deprecated offset with validation error before API call", async () => {
  await withServer(async ({ client, requests }) => {
    const { tools } = await client.listTools();
    for (const tool of ["menu_products", "menu_modifiers", "menu_recipes"]) {
      const def = tools.find((t) => t.name === tool);
      assert.ok(def, `missing tool ${tool}`);
      assert.ok("offset" in def.inputSchema.properties, `${tool} should accept offset in schema to report deprecation`);
      for (const args of [{ offset: 25 }, { offset: 0, dry_run: true }]) {
        const res = await client.callTool({ name: tool, arguments: args });
        assert.equal(res.isError, true, `${tool} should reject ${JSON.stringify(args)}`);
        const env = parseResult(res);
        assert.equal(env.schema_version, "waro.agent.v1");
        assert.equal(env.ok, false);
        assert.equal(env.command, tool.replace(/_/g, " "));
        assert.equal(env.error.kind, "validation");
        assert.equal(env.error.message, "offset is deprecated; use page/limit");
      }
    }
    assert.equal(requests.length, 0);
  });
});

test("menu list tools validate fields on dry_run and skip network", async () => {
  await withServer(async ({ client, requests }) => {
    const bad = await client.callTool({ name: "menu_products", arguments: { fields: "id,bogus", dry_run: true } });
    assert.equal(bad.isError, true);
    assert.equal(parseResult(bad).error.kind, "validation");
    assert.equal(requests.length, 0);

    const ok = await client.callTool({ name: "menu_modifiers", arguments: { search: "salsa", dry_run: true } });
    assert.notEqual(ok.isError, true, `menu_modifiers dry_run failed: ${JSON.stringify(ok)}`);
    const out = parseResult(ok);
    assert.equal(out.dry_run, true);
    assert.equal(out.method, "GET");
    assert.equal(out.path, "/v1/agent/menu/modifier-groups?page=1&limit=50&search=salsa");
    assert.equal(requests.length, 0);
  });
});

test("GET read tools use exact paths, menu query and product interpolation", async () => {
  await withServer(async ({ client, requests }) => {
    let res = await client.callTool({ name: "restaurant_profile", arguments: {} });
    assert.notEqual(res.isError, true, `restaurant_profile returned error: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/restaurant");
    let env = parseResult(res);
    assert.equal(env.schema_version, "waro.agent.v1");
    assert.equal(env.path, "/v1/restaurant");

    requests.length = 0;
    res = await client.callTool({ name: "menu_public", arguments: { category_id: PROFILE_ID } });
    assert.notEqual(res.isError, true, `menu_public returned error: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `/v1/menu?category_id=${PROFILE_ID}`);
    env = parseResult(res);
    assert.equal(env.path, "/v1/menu");
    assert.equal(env.row_path, "data");

    requests.length = 0;
    res = await client.callTool({ name: "product_detail", arguments: { product_id: PROFILE_ID } });
    assert.notEqual(res.isError, true, `product_detail returned error: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `/v1/product/${PROFILE_ID}`);
    env = parseResult(res);
    assert.equal(env.path, "/v1/product/{product_id}");
    assert.equal(env.method, "GET");

    requests.length = 0;
    const bad = await client.callTool({ name: "product_detail", arguments: { product_id: "not-a-uuid" } });
    assert.equal(bad.isError, true);
    assert.equal(requests.length, 0);
  });
});

test("batch 2 dry_run validates fields and skips network", async () => {
  await withServer(async ({ client, requests }) => {
    let res = await client.callTool({
      name: "suppliers_list",
      arguments: { fields: "name,bogus", dry_run: true },
    });
    assert.equal(res.isError, true);
    const err = parseResult(res);
    assert.equal(err.ok, false);
    assert.equal(err.error.kind, "validation");
    assert.match(err.error.message, /unknown field 'bogus'/);

    res = await client.callTool({
      name: "suppliers_list",
      arguments: { fields: "name,phone", dry_run: true },
    });
    assert.notEqual(res.isError, true, `suppliers_list dry_run returned error: ${JSON.stringify(res)}`);
    assert.equal(parseResult(res).dry_run, true);
    assert.equal(requests.length, 0);

    res = await client.callTool({
      name: "product_detail",
      arguments: { product_id: PROFILE_ID, fields: "id,name", dry_run: true },
    });
    assert.notEqual(res.isError, true, `product_detail dry_run returned error: ${JSON.stringify(res)}`);
    const out = parseResult(res);
    assert.equal(out.dry_run, true);
    assert.equal(out.path, `/v1/product/${PROFILE_ID}`);
    assert.equal(requests.length, 0);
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

test("sales_metrics ranges is number[] only for ticket grouping", async () => {
  await withServer(async ({ client, requests }) => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "sales_metrics");
    assert.equal(tool.inputSchema.properties.ranges.type, "array");
    assert.equal(tool.inputSchema.properties.ranges.items.type, "number");

    const rejected = await client.callTool({ name: "sales_metrics", arguments: { ranges: [0, 15000, 50000] } });
    assert.equal(rejected.isError, true);
    const err = parseResult(rejected);
    assert.equal(err.ok, false);
    assert.equal(err.error.kind, "validation");
    assert.match(err.error.message, /group_by='ticket'/);
    assert.equal(requests.length, 0);

    const rejectedGroup = await client.callTool({ name: "sales_metrics", arguments: { group_by: "product", ranges: [0, 100] } });
    assert.equal(rejectedGroup.isError, true);
    assert.equal(requests.length, 0);

    const ok = await client.callTool({ name: "sales_metrics", arguments: { group_by: "ticket", ranges: [0, 15000, 50000] } });
    assert.notEqual(ok.isError, true, `sales_metrics returned error: ${JSON.stringify(ok)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/sales/metrics");
    assert.deepEqual(requests[0].body.ranges, [0, 15000, 50000]);
    assert.equal(requests[0].body.groupBy, "ticket");
  });
});

test("compare_to='custom' requires both custom dates", async () => {
  await withServer(async ({ client, requests }) => {
    for (const tool of ["sales_metrics", "customers_metrics", "analytics_food_cost"]) {
      const bad = await client.callTool({ name: tool, arguments: { compare_to: "custom" } });
      assert.equal(bad.isError, true, `${tool} should reject custom without dates`);
      const err = parseResult(bad);
      assert.equal(err.ok, false);
      assert.equal(err.error.kind, "validation");
      assert.match(err.error.message, /compare_from and compare_date_to/);
    }
    assert.equal(requests.length, 0);

    const ok = await client.callTool({ name: "sales_metrics", arguments: { compare_to: "custom", compare_from: "2026-01-01", compare_date_to: "2026-01-31" } });
    assert.notEqual(ok.isError, true, `sales_metrics custom ok failed: ${JSON.stringify(ok)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.compareTo, "custom");
    assert.equal(requests[0].body.compareFrom, "2026-01-01");
    assert.equal(requests[0].body.compareDateTo, "2026-01-31");
  });
});

test("sales_metrics ranges requires at least 2 values", async () => {
  await withServer(async ({ client, requests }) => {
    for (const ranges of [[], [15000]]) {
      const bad = await client.callTool({ name: "sales_metrics", arguments: { group_by: "ticket", ranges } });
      assert.equal(bad.isError, true);
      assert.equal(requests.length, 0);
    }
    const ok = await client.callTool({ name: "sales_metrics", arguments: { group_by: "ticket", ranges: [0, 15000] } });
    assert.notEqual(ok.isError, true);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].body.ranges, [0, 15000]);
  });
});

test("metrics_overview compare dates must be sent together", async () => {
  await withServer(async ({ client, requests }) => {
    const bad = await client.callTool({ name: "metrics_overview", arguments: { compare_from: "2026-01-01" } });
    assert.equal(bad.isError, true);
    const err = parseResult(bad);
    assert.equal(err.error.kind, "validation");
    assert.match(err.error.message, /must be sent together/);
    assert.equal(requests.length, 0);
    const ok = await client.callTool({ name: "metrics_overview", arguments: { compare_from: "2026-01-01", compare_to: "2026-01-31" } });
    assert.notEqual(ok.isError, true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.compareFrom, "2026-01-01");
    assert.equal(requests[0].body.compareTo, "2026-01-31");
  });
});

test("menu CRUD tools expose annotations and menu read extras", async () => {
  await withServer(async ({ client, requests }) => {
    const { tools } = await client.listTools();
    const writeTools = [
      "menu_product_create",
      "menu_product_update",
      "menu_product_delete",
      "menu_category_create",
      "menu_category_update",
      "menu_category_delete",
      "menu_modifier_group_create",
      "menu_modifier_group_update",
      "menu_modifier_group_delete",
      "menu_recipe_base_create",
      "menu_recipe_base_update",
      "menu_recipe_base_delete",
    ];
    for (const name of writeTools) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, `missing tool ${name}`);
      assert.equal(tool.annotations?.readOnlyHint, false, `${name} readOnlyHint`);
      if (name.endsWith("_delete")) {
        assert.equal(tool.annotations?.destructiveHint, true, `${name} destructiveHint`);
      }
    }
    for (const name of ["menu_categories_list", "menu_check_name", "menu_category_delete_impact"]) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, `missing tool ${name}`);
      assert.equal(tool.annotations?.readOnlyHint, true, `${name} readOnlyHint`);
    }

    let res = await client.callTool({ name: "menu_categories_list", arguments: { search: "Bebidas", limit: 10 } });
    assert.notEqual(res.isError, true, `menu_categories_list failed: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, "/v1/agent/menu/categories?search=Bebidas&limit=10");
    let env = parseResult(res);
    assert.equal(env.schema_version, "waro.agent.v1");
    assert.equal(env.command, "menu categories list");
    assert.equal(env.scope, "menu:read");

    requests.length = 0;
    res = await client.callTool({ name: "menu_check_name", arguments: { entity: "products", name: "Pizza" } });
    assert.notEqual(res.isError, true, `menu_check_name failed: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, "/v1/agent/menu/check-name?entity=products&name=Pizza");

    requests.length = 0;
    res = await client.callTool({ name: "menu_category_delete_impact", arguments: { category_id: PROFILE_ID } });
    assert.notEqual(res.isError, true, `menu_category_delete_impact failed: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `/v1/agent/menu/categories/${PROFILE_ID}/delete-impact`);

    requests.length = 0;
    const bad = await client.callTool({ name: "menu_category_delete_impact", arguments: { category_id: "not-a-uuid" } });
    assert.equal(bad.isError, true);
    const badEnv = parseResult(bad);
    assert.equal(badEnv.ok, false);
    assert.equal(badEnv.error.kind, "validation");
    assert.equal(requests.length, 0);
  });
});

test("menu CRUD create/update forward exact methods, paths and bodies", async () => {
  const cases = [
    {
      tool: "menu_product_create",
      args: {
        name: "Pizza",
        price: 12000,
        category_id: PROFILE_ID,
        description: "Masa madre",
        ingredients: [{ ingredient_id: PROFILE_ID, quantity: 2, unit: "und" }],
        fields: "id,name",
      },
      method: "POST",
      path: "/v1/agent/menu/products",
      body: {
        name: "Pizza",
        price: 12000,
        category_id: PROFILE_ID,
        description: "Masa madre",
        ingredients: [{ ingredient_id: PROFILE_ID, quantity: 2, unit: "und" }],
      },
    },
    {
      tool: "menu_product_update",
      args: { product_id: PROFILE_ID, price: 13000, is_available: false },
      method: "PUT",
      path: `/v1/agent/menu/products/${PROFILE_ID}`,
      body: { price: 13000, is_available: false },
    },
    {
      tool: "menu_category_create",
      args: { name: "Bebidas", color: "#FF8800" },
      method: "POST",
      path: "/v1/agent/menu/categories",
      body: { name: "Bebidas", color: "#FF8800" },
    },
    {
      tool: "menu_category_update",
      args: { category_id: PROFILE_ID, description: null },
      method: "PUT",
      path: `/v1/agent/menu/categories/${PROFILE_ID}`,
      body: { description: null },
    },
    {
      tool: "menu_modifier_group_create",
      args: {
        name: "Extras",
        min_qty: 0,
        max_qty: 2,
        is_required: false,
        product_ids: [PROFILE_ID],
        modifiers: [{ name: "Queso", price: 2000, option_type: "INGREDIENT", ingredient_id: PROFILE_ID }],
      },
      method: "POST",
      path: "/v1/agent/menu/modifier-groups",
      body: {
        name: "Extras",
        min_qty: 0,
        max_qty: 2,
        is_required: false,
        product_ids: [PROFILE_ID],
        modifiers: [{ name: "Queso", price: 2000, option_type: "INGREDIENT", ingredient_id: PROFILE_ID }],
      },
    },
    {
      tool: "menu_modifier_group_update",
      args: { group_id: PROFILE_ID, is_required: true },
      method: "PUT",
      path: `/v1/agent/menu/modifier-groups/${PROFILE_ID}`,
      body: { is_required: true },
    },
    {
      tool: "menu_recipe_base_create",
      args: {
        name: "Masa base",
        ingredients: [{ ingredient_id: PROFILE_ID, base_quantity: 500, unit: "gr" }],
      },
      method: "POST",
      path: "/v1/agent/menu/recipe-bases",
      body: {
        name: "Masa base",
        ingredients: [{ ingredient_id: PROFILE_ID, base_quantity: 500, unit: "gr" }],
      },
    },
    {
      tool: "menu_recipe_base_update",
      args: { recipe_base_id: PROFILE_ID, rendimiento_total: 10 },
      method: "PUT",
      path: `/v1/agent/menu/recipe-bases/${PROFILE_ID}`,
      body: { rendimiento_total: 10 },
    },
  ];

  await withServer(async ({ client, requests }) => {
    for (const c of cases) {
      requests.length = 0;
      const res = await client.callTool({ name: c.tool, arguments: c.args });
      assert.notEqual(res.isError, true, `${c.tool} failed: ${JSON.stringify(res)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      assert.equal(requests[0].method, c.method, `${c.tool} method`);
      assert.equal(requests[0].url, c.path, `${c.tool} path`);
      assert.deepEqual(requests[0].body, c.body, `${c.tool} body`);
    }
  });
});

test("menu CRUD deletes require reason + confirm:true and forward DELETE body", async () => {
  const deletes = [
    { tool: "menu_product_delete", idKey: "product_id", path: `/v1/agent/menu/products/${PROFILE_ID}` },
    { tool: "menu_category_delete", idKey: "category_id", path: `/v1/agent/menu/categories/${PROFILE_ID}` },
    { tool: "menu_modifier_group_delete", idKey: "group_id", path: `/v1/agent/menu/modifier-groups/${PROFILE_ID}` },
    { tool: "menu_recipe_base_delete", idKey: "recipe_base_id", path: `/v1/agent/menu/recipe-bases/${PROFILE_ID}` },
  ];

  await withServer(async ({ client, requests }) => {
    for (const c of deletes) {
      for (const args of [
        { [c.idKey]: PROFILE_ID },
        { [c.idKey]: PROFILE_ID, reason: "  ", confirm: true },
        { [c.idKey]: PROFILE_ID, reason: "limpieza" },
        { [c.idKey]: PROFILE_ID, reason: "limpieza", confirm: false },
      ]) {
        const bad = await client.callTool({ name: c.tool, arguments: args });
        assert.equal(bad.isError, true, `${c.tool} should reject ${JSON.stringify(args)}`);
        const err = parseResult(bad);
        assert.equal(err.schema_version, "waro.agent.v1");
        assert.equal(err.ok, false);
        assert.equal(err.error.kind, "validation");
        assert.equal(requests.length, 0, `${c.tool} should make no API call on validation error`);
      }

      const ok = await client.callTool({ name: c.tool, arguments: { [c.idKey]: PROFILE_ID, reason: "limpieza", confirm: true } });
      assert.notEqual(ok.isError, true, `${c.tool} failed: ${JSON.stringify(ok)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      assert.equal(requests[0].method, "DELETE", `${c.tool} method`);
      assert.equal(requests[0].url, c.path, `${c.tool} path`);
      assert.deepEqual(requests[0].body, { reason: "limpieza" }, `${c.tool} body`);
      requests.length = 0;
    }
  });
});

test("menu CRUD dry_run validates and returns planned body without API call", async () => {
  await withServer(async ({ client, requests }) => {
    let res = await client.callTool({
      name: "menu_product_create",
      arguments: { name: "Pizza", price: 12000, category_id: PROFILE_ID, dry_run: true },
    });
    assert.notEqual(res.isError, true, `menu_product_create dry_run failed: ${JSON.stringify(res)}`);
    let out = parseResult(res);
    assert.equal(out.dry_run, true);
    assert.equal(out.method, "POST");
    assert.equal(out.path, "/v1/agent/menu/products");
    assert.deepEqual(out.body, { name: "Pizza", price: 12000, category_id: PROFILE_ID });
    assert.equal(requests.length, 0);

    res = await client.callTool({
      name: "menu_category_update",
      arguments: { category_id: PROFILE_ID, name: "Bebidas", dry_run: true },
    });
    assert.notEqual(res.isError, true, `menu_category_update dry_run failed: ${JSON.stringify(res)}`);
    out = parseResult(res);
    assert.equal(out.dry_run, true);
    assert.equal(out.method, "PUT");
    assert.equal(out.path, `/v1/agent/menu/categories/${PROFILE_ID}`);
    assert.deepEqual(out.body, { name: "Bebidas" });
    assert.equal(requests.length, 0);

    res = await client.callTool({
      name: "menu_product_delete",
      arguments: { product_id: PROFILE_ID, reason: "limpieza", confirm: true, dry_run: true },
    });
    assert.notEqual(res.isError, true, `menu_product_delete dry_run failed: ${JSON.stringify(res)}`);
    out = parseResult(res);
    assert.equal(out.dry_run, true);
    assert.equal(out.method, "DELETE");
    assert.equal(out.path, `/v1/agent/menu/products/${PROFILE_ID}`);
    assert.deepEqual(out.body, { reason: "limpieza" });
    assert.equal(requests.length, 0);

    const bad = await client.callTool({
      name: "menu_product_create",
      arguments: { name: "Pizza", category_id: "nope", dry_run: true },
    });
    assert.equal(bad.isError, true);
    const err = parseResult(bad);
    assert.equal(err.schema_version, "waro.agent.v1");
    assert.equal(err.error.kind, "validation");
    assert.equal(requests.length, 0);
  });
});

test("menu CRUD maps 403 scope, 409 dependents, quota and 422 to readable envelopes", async () => {
  const cases = [
    {
      status: 403,
      body: { error: true, message: "API key no tiene el permiso requerido: menu:write" },
      tool: "menu_category_create",
      args: { name: "Bebidas" },
      kind: "api",
      pattern: /Insufficient scope: API key no tiene el permiso requerido: menu:write/,
    },
    {
      status: 409,
      body: { detail: { code: "category_has_dependents", counts: { products: 3 }, message: "La categoría tiene productos asociados que impiden su eliminación." } },
      tool: "menu_category_delete",
      args: { category_id: PROFILE_ID, reason: "limpieza", confirm: true },
      kind: "api",
      pattern: /Conflict: La categoría tiene productos asociados que impiden su eliminación\. \(products: 3\)/,
    },
    {
      status: 429,
      body: { error: true, message: "Límite del plan alcanzado", details: { code: "quota_exceeded", resource: "menu_products", used: 10, limit: 10 } },
      tool: "menu_product_create",
      args: { name: "Pizza", price: 1000, category_id: PROFILE_ID },
      kind: "api",
      pattern: /Plan quota exceeded: Límite del plan alcanzado \(menu_products\)/,
    },
    {
      status: 422,
      body: { detail: [{ loc: ["body", "price"], msg: "Input should be greater than or equal to 0", type: "greater_than_equal" }] },
      tool: "menu_product_create",
      args: { name: "Pizza", price: 1000, category_id: PROFILE_ID },
      kind: "validation",
      pattern: /Invalid request: body\.price: Input should be greater than or equal to 0/,
    },
  ];

  for (const c of cases) {
    await withApiResponder(() => ({ status: c.status, body: c.body }), async ({ client, requests }) => {
      const res = await client.callTool({ name: c.tool, arguments: c.args });
      assert.equal(res.isError, true, `HTTP ${c.status} should surface as isError`);
      const env = parseResult(res);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.ok, false);
      assert.equal(env.command, c.tool.replace(/_/g, " "));
      assert.equal(env.error.kind, c.kind, `HTTP ${c.status} kind`);
      assert.match(env.error.message, c.pattern);
      assert.equal(requests.length, 1);
    });
  }
});
