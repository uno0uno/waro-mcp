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

test("tool list exposes 81 tools, batch 2 tools and no dead 'all' param", async () => {
  await withServer(async ({ client }) => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 81);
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
      "menu_stations_list",
      "menu_category_station_list",
      "menu_tax_config_get",
      "menu_ingredients_list",
      "menu_ingredient_get",
      "menu_ingredient_match",
      "menu_ingredient_variants",
      "menu_warehouse_categories_list",
      "menu_purchase_units_by_ingredient",
      "menu_incomplete_resale_list",
      "menu_product_convert_to_resale",
      "menu_product_set_image",
      "menu_ingredient_create",
      "menu_ingredient_update",
      "menu_ingredient_archive",
      "menu_ingredient_restore",
      "menu_ingredient_unit_weight",
      "menu_ingredient_delete",
      "menu_warehouse_category_create",
      "menu_warehouse_category_update",
      "menu_warehouse_category_archive",
      "menu_purchase_unit_create",
      "menu_purchase_unit_update",
      "menu_purchase_unit_delete",
      "menu_category_station_set",
      "menu_category_station_delete",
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

test("support catalog read tools use exact paths, query keys, scopes and annotations", async () => {
  const responder = ({ method, url }) => {
    const path = new URL(url, "http://localhost").pathname;
    assert.equal(method, "GET");
    if (path === "/v1/agent/menu/tax-config") {
      return { status: 200, body: { success: true, data: { iva_applicable: true, iva_rate: 0.19 }, meta: { tenantId: "t1", tokenId: "tk1" } } };
    }
    if (path === "/v1/agent/menu/ingredients/match" || path === `/v1/agent/menu/ingredients/${PROFILE_ID}`) {
      return { status: 200, body: { success: true, data: { id: PROFILE_ID, name: "Queso", unit: "kg", type: "food", score: 0.9 }, meta: { tenantId: "t1", tokenId: "tk1" } } };
    }
    return {
      status: 200,
      body: {
        success: true,
        data: [{ id: "row-1", name: "Row", scope: "global", is_active: true }],
        meta: { tenantId: "t1", tokenId: "tk1", total: 30, page: 2, limit: 25 },
      },
    };
  };

  const cases = [
    {
      tool: "menu_stations_list",
      args: { fields: "id" },
      path: "/v1/agent/menu/stations",
      scope: "menu:read",
      shape: "data_rows",
    },
    {
      tool: "menu_category_station_list",
      args: {},
      path: "/v1/agent/menu/stations/categories",
      scope: "menu:read",
      shape: "data_rows",
    },
    {
      tool: "menu_tax_config_get",
      args: {},
      path: "/v1/agent/menu/tax-config",
      scope: "menu:read",
      shape: "data_object",
    },
    {
      tool: "menu_ingredients_list",
      args: { page: 2, limit: 25, search: "queso", category: "lacteos", type: "food", is_resale: true, show_archived: false, unit: "kg" },
      path: "/v1/agent/menu/ingredients",
      query: { page: "2", limit: "25", search: "queso", category: "lacteos", type: "food", is_resale: "true", show_archived: "false", unit: "kg" },
      scope: "menu:read",
      shape: "data_rows",
      paginates: true,
    },
    {
      tool: "menu_ingredient_match",
      args: { name: "Queso", threshold: 0.5 },
      path: "/v1/agent/menu/ingredients/match",
      query: { name: "Queso", threshold: "0.5" },
      scope: "menu:read",
      shape: "data_object",
    },
    {
      tool: "menu_ingredient_get",
      args: { ingredient_id: PROFILE_ID },
      requestPath: `/v1/agent/menu/ingredients/${PROFILE_ID}`,
      contractPath: "/v1/agent/menu/ingredients/{ingredient_id}",
      scope: "menu:read",
      shape: "data_object",
    },
    {
      tool: "menu_ingredient_variants",
      args: { ingredient_id: PROFILE_ID },
      requestPath: `/v1/agent/menu/ingredients/${PROFILE_ID}/variants`,
      contractPath: "/v1/agent/menu/ingredients/{ingredient_id}/variants",
      scope: "menu:read",
      shape: "data_rows",
    },
    {
      tool: "menu_warehouse_categories_list",
      args: { search: "Beb", limit: 10, include_archived: true },
      path: "/v1/agent/menu/warehouse-categories",
      query: { search: "Beb", limit: "10", include_archived: "true" },
      scope: "warehouse:read",
      shape: "data_rows",
    },
    {
      tool: "menu_purchase_units_by_ingredient",
      args: { ingredient_id: PROFILE_ID, active_only: false },
      requestPath: `/v1/agent/menu/purchase-units/by-ingredient/${PROFILE_ID}`,
      contractPath: "/v1/agent/menu/purchase-units/by-ingredient/{ingredient_id}",
      query: { active_only: "false" },
      scope: "warehouse:read",
      shape: "data_rows",
    },
    {
      tool: "menu_incomplete_resale_list",
      args: {},
      path: "/v1/agent/menu/incomplete-resale",
      scope: "warehouse:read",
      shape: "data_rows",
    },
  ];

  await withApiResponder(responder, async ({ client, requests }) => {
    const { tools } = await client.listTools();
    for (const c of cases) {
      const tool = tools.find((t) => t.name === c.tool);
      assert.ok(tool, `missing tool ${c.tool}`);
      assert.equal(tool.annotations?.readOnlyHint, true, `${c.tool} readOnlyHint`);

      requests.length = 0;
      const res = await client.callTool({ name: c.tool, arguments: c.args });
      assert.notEqual(res.isError, true, `${c.tool} failed: ${JSON.stringify(res)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      const reqUrl = new URL(requests[0].url, "http://localhost");
      assert.equal(requests[0].method, "GET", `${c.tool} method`);
      assert.equal(reqUrl.pathname, c.requestPath ?? c.path, `${c.tool} request path`);
      const expectedQuery = c.query ?? {};
      assert.equal(reqUrl.searchParams.size, Object.keys(expectedQuery).length, `${c.tool} exact query keys`);
      for (const [key, value] of Object.entries(expectedQuery)) {
        assert.equal(reqUrl.searchParams.get(key), value, `${c.tool} query.${key}`);
      }
      const env = parseResult(res);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.ok, true);
      assert.equal(env.command, c.tool.replace(/_/g, " "));
      assert.equal(env.method, "GET");
      assert.equal(env.path, c.contractPath ?? c.path, `${c.tool} envelope path`);
      assert.equal(env.scope, c.scope, `${c.tool} scope`);
      assert.equal(env.paginates, c.paginates ?? false, `${c.tool} paginates`);
      if (c.shape === "data_rows") {
        assert.ok(Array.isArray(env.rows));
        assert.equal(env.data, null);
      } else {
        assert.equal(env.rows.length, 1, `${c.tool} rows from data_object`);
        assert.ok(env.data && typeof env.data === "object", `${c.tool} data object`);
      }
      if (c.tool === "menu_stations_list") {
        assert.deepEqual(env.rows, [{ id: "row-1" }], "fields filter applied");
        assert.deepEqual(env.applied_fields, ["id"]);
      }
      if (c.paginates) {
        assert.deepEqual(env.pagination, { limit: 25, page: 2, total: 30, hasMore: false });
      }

      requests.length = 0;
      const dry = await client.callTool({ name: c.tool, arguments: { ...c.args, dry_run: true } });
      assert.notEqual(dry.isError, true, `${c.tool} dry_run failed: ${JSON.stringify(dry)}`);
      const dryOut = parseResult(dry);
      assert.equal(dryOut.dry_run, true);
      assert.equal(dryOut.method, "GET");
      const dryUrl = new URL(dryOut.path, "http://localhost");
      assert.equal(dryUrl.pathname, c.requestPath ?? c.path, `${c.tool} dry_run path`);
      assert.equal(dryUrl.searchParams.size, Object.keys(c.query ?? {}).length, `${c.tool} dry_run query keys`);
      assert.equal(requests.length, 0, `${c.tool} dry_run should make no API call`);
    }
  });
});

test("support catalog reads validate UUIDs and required name without API call", async () => {
  await withApiResponder(() => ({ status: 200, body: { success: true, data: [] } }), async ({ client, requests }) => {
    for (const [tool, args] of [
      ["menu_ingredient_get", { ingredient_id: "nope" }],
      ["menu_ingredient_variants", { ingredient_id: "nope" }],
      ["menu_purchase_units_by_ingredient", { ingredient_id: "nope" }],
    ]) {
      const res = await client.callTool({ name: tool, arguments: args });
      assert.equal(res.isError, true, `${tool} should reject invalid UUID`);
      const env = parseResult(res);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.ok, false);
      assert.equal(env.error.kind, "validation");
    }
    const missing = await client.callTool({ name: "menu_ingredient_get", arguments: {} });
    assert.equal(missing.isError, true);
    const matchBlank = await client.callTool({ name: "menu_ingredient_match", arguments: { name: "   " } });
    assert.equal(matchBlank.isError, true);
    const blankEnv = parseResult(matchBlank);
    assert.equal(blankEnv.error.kind, "validation");
    assert.equal(requests.length, 0);
  });
});

test("menu_product_set_image accepts only source_url, rejects data/base64 and returns permanent URL", async () => {
  const sourceUrl = "https://example.com/producto.png";
  const responder = ({ method, url, body }) => {
    if (method === "POST" && url === "/v1/agent/menu/products/upload-image") {
      assert.deepEqual(body, { source_url: sourceUrl });
      return {
        status: 200,
        body: {
          success: true,
          data: { url: "https://pub-123.r2.dev/product-images/tenant/uuid.png" },
          meta: { tenantId: "t1", tokenId: "tk1", resource: "product_image" },
        },
      };
    }
    return { status: 500, body: { detail: "unexpected" } };
  };

  await withApiResponder(responder, async ({ client, requests }) => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "menu_product_set_image");
    assert.ok(tool, "missing menu_product_set_image");
    assert.equal(tool.annotations?.readOnlyHint, false);
    const props = Object.keys(tool.inputSchema.properties ?? {});
    assert.ok(props.includes("source_url"));
    for (const forbidden of ["file", "image_base64", "base64", "multipart"]) {
      assert.equal(props.includes(forbidden), false, `source_url only, no ${forbidden}`);
    }

    const dataUri = await client.callTool({ name: "menu_product_set_image", arguments: { source_url: "data:image/png;base64,AAAA" } });
    assert.equal(dataUri.isError, true);
    const dataEnv = parseResult(dataUri);
    assert.equal(dataEnv.schema_version, "waro.agent.v1");
    assert.equal(dataEnv.ok, false);
    assert.equal(dataEnv.error.kind, "validation");
    assert.match(dataEnv.error.message, /data: URIs and base64 are not supported/);
    assert.equal(requests.length, 0);

    const rawBase64 = await client.callTool({ name: "menu_product_set_image", arguments: { source_url: "aGVsbG8=" } });
    assert.equal(rawBase64.isError, true);
    assert.equal(requests.length, 0);

    const dry = await client.callTool({ name: "menu_product_set_image", arguments: { source_url: sourceUrl, dry_run: true } });
    assert.notEqual(dry.isError, true, `dry_run failed: ${JSON.stringify(dry)}`);
    const dryOut = parseResult(dry);
    assert.equal(dryOut.dry_run, true);
    assert.equal(dryOut.method, "POST");
    assert.equal(dryOut.path, "/v1/agent/menu/products/upload-image");
    assert.deepEqual(dryOut.body, { source_url: sourceUrl });
    assert.equal(requests.length, 0);

    const res = await client.callTool({ name: "menu_product_set_image", arguments: { source_url: sourceUrl } });
    assert.notEqual(res.isError, true, `set_image failed: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, "/v1/agent/menu/products/upload-image");
    assert.deepEqual(requests[0].body, { source_url: sourceUrl });
    const env = parseResult(res);
    assert.equal(env.schema_version, "waro.agent.v1");
    assert.equal(env.ok, true);
    assert.equal(env.command, "menu product set image");
    assert.equal(env.scope, "menu:write");
    assert.deepEqual(env.data, { url: "https://pub-123.r2.dev/product-images/tenant/uuid.png" });
    assert.deepEqual(env.rows, [{ url: "https://pub-123.r2.dev/product-images/tenant/uuid.png" }]);
  });

  await withApiResponder(() => ({ status: 400, body: { detail: "source_url must use https" } }), async ({ client }) => {
    const res = await client.callTool({ name: "menu_product_set_image", arguments: { source_url: "http://example.com/a.png" } });
    assert.equal(res.isError, true);
    const env = parseResult(res);
    assert.equal(env.error.kind, "api");
    assert.match(env.error.message, /source_url must use https/);
  });
});

test("menu_product_convert_to_resale composes ingredient + product update with dry_run and rollback", async () => {
  const product = {
    id: PROFILE_ID,
    name: "Cerveza Artesanal",
    category_name: "Bebidas",
    is_resale: false,
    is_combo: false,
    open_priced: false,
    product_base_type_id: null,
    ingredients: [],
    recipe_bases: [],
    recipe_base_ids: [],
    modifier_groups: [],
  };
  const responder = ({ method, url }) => {
    if (method === "GET" && url === `/v1/agent/menu/products/${PROFILE_ID}`) {
      return { status: 200, body: { success: true, data: product, meta: { tenantId: "t1", tokenId: "tk1" } } };
    }
    if (method === "POST" && url === "/v1/agent/menu/ingredients") {
      return { status: 200, body: { success: true, data: { id: PROFILE_ID, name: "Cerveza Artesanal", unit: "und", is_resale: true }, meta: { tenantId: "t1", tokenId: "tk1" } } };
    }
    if (method === "PUT" && url === `/v1/agent/menu/products/${PROFILE_ID}`) {
      return {
        status: 200,
        body: {
          success: true,
          data: { id: PROFILE_ID, name: "Cerveza Artesanal", is_resale: true, allow_modifiers: false, ingredients: [{ ingredient_id: PROFILE_ID, quantity: 1, unit: "und" }] },
          meta: { tenantId: "t1", tokenId: "tk1" },
        },
      };
    }
    return { status: 500, body: { detail: "unexpected" } };
  };

  await withApiResponder(responder, async ({ client, requests }) => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "menu_product_convert_to_resale");
    assert.ok(tool, "missing menu_product_convert_to_resale");
    assert.equal(tool.annotations?.readOnlyHint, false);
    for (const key of ["product_id", "resale_unit_weight_gr", "resale_unit_weight_unit", "resale_ingredient_type", "resale_ingredient_category"]) {
      assert.ok(key in tool.inputSchema.properties, `missing ${key}`);
    }

    const bad = await client.callTool({ name: "menu_product_convert_to_resale", arguments: { product_id: "nope", resale_unit_weight_gr: 500 } });
    assert.equal(bad.isError, true);
    const badEnv = parseResult(bad);
    assert.equal(badEnv.schema_version, "waro.agent.v1");
    assert.equal(badEnv.error.kind, "validation");
    assert.equal(requests.length, 0);

    const dry = await client.callTool({
      name: "menu_product_convert_to_resale",
      arguments: { product_id: PROFILE_ID, resale_unit_weight_gr: 500, resale_unit_weight_unit: "ml", resale_ingredient_type: "supply", resale_ingredient_category: "Bebidas", dry_run: true },
    });
    assert.notEqual(dry.isError, true, `dry_run failed: ${JSON.stringify(dry)}`);
    const dryOut = parseResult(dry);
    const draftIngredient = {
      name: "<product name>",
      unit: "und",
      type: "supply",
      category: "Bebidas",
      is_resale: true,
      unit_weight_gr: 500,
      unit_weight_unit: "ml",
      purchase_units: [{ purchase_unit: "und", is_default: true }],
    };
    assert.equal(dryOut.dry_run, true);
    assert.equal(dryOut.method, "POST");
    assert.equal(dryOut.path, "/v1/agent/menu/ingredients");
    assert.deepEqual(dryOut.body, draftIngredient);
    assert.equal(dryOut.calls.length, 2);
    assert.deepEqual(dryOut.calls[0], { method: "POST", path: "/v1/agent/menu/ingredients", body: draftIngredient });
    assert.deepEqual(dryOut.calls[1], {
      method: "PUT",
      path: `/v1/agent/menu/products/${PROFILE_ID}`,
      body: { is_resale: true, allow_modifiers: false, ingredients: [{ ingredient_id: "<ingredient_id from step 1>", quantity: 1, unit: "und" }] },
    });
    assert.deepEqual(dryOut.requires_scopes, ["warehouse:write", "menu:write"]);
    assert.equal(requests.length, 0);

    const res = await client.callTool({ name: "menu_product_convert_to_resale", arguments: { product_id: PROFILE_ID, resale_unit_weight_gr: 500 } });
    assert.notEqual(res.isError, true, `convert failed: ${JSON.stringify(res)}`);
    assert.equal(requests.length, 3);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, `/v1/agent/menu/products/${PROFILE_ID}`);
    assert.equal(requests[1].method, "POST");
    assert.equal(requests[1].url, "/v1/agent/menu/ingredients");
    assert.deepEqual(requests[1].body, {
      name: "Cerveza Artesanal",
      unit: "und",
      type: "food",
      category: "Bebidas",
      is_resale: true,
      unit_weight_gr: 500,
      unit_weight_unit: "gr",
      purchase_units: [{ purchase_unit: "und", is_default: true }],
    });
    assert.equal(requests[2].method, "PUT");
    assert.equal(requests[2].url, `/v1/agent/menu/products/${PROFILE_ID}`);
    assert.deepEqual(requests[2].body, {
      is_resale: true,
      allow_modifiers: false,
      ingredients: [{ ingredient_id: PROFILE_ID, quantity: 1, unit: "und" }],
    });
    const env = parseResult(res);
    assert.equal(env.schema_version, "waro.agent.v1");
    assert.equal(env.ok, true);
    assert.equal(env.command, "menu product convert to resale");
    assert.equal(env.scope, "warehouse:write+menu:write");
    assert.equal(env.method, "PUT");
    assert.equal(env.path, "/v1/agent/menu/products/{product_id}");
    assert.equal(env.data.id, PROFILE_ID);
    assert.equal(env.data.is_resale, true);
    assert.equal(env.data.resale_ingredient_id, PROFILE_ID);
    assert.equal(env.rows[0].resale_ingredient_id, PROFILE_ID);
  });

  // Eligibility guardrails mirror convert-to-resale rules before creating any ingredient.
  for (const [label, override, pattern] of [
    ["already resale", { is_resale: true }, /already resale/],
    ["combo", { is_combo: true }, /Combos cannot be converted/],
    ["open priced", { open_priced: true }, /Open-priced products cannot be converted/],
    ["with recipe", { ingredients: [{ ingredient_id: PROFILE_ID, quantity: 1, unit: "und" }] }, /remove them before converting/],
    ["with modifiers", { modifier_groups: [{ id: PROFILE_ID, name: "Extras" }] }, /modifier groups/],
  ]) {
    await withApiResponder(
      () => ({ status: 200, body: { success: true, data: { ...product, ...override }, meta: { tenantId: "t1", tokenId: "tk1" } } }),
      async ({ client, requests }) => {
        const res = await client.callTool({ name: "menu_product_convert_to_resale", arguments: { product_id: PROFILE_ID, resale_unit_weight_gr: 500 } });
        assert.equal(res.isError, true, `${label} should be rejected`);
        const env = parseResult(res);
        assert.equal(env.error.kind, "validation");
        assert.match(env.error.message, pattern);
        assert.equal(requests.length, 1, `${label} should only GET product`);
      },
    );
  }

  // PUT failure rolls back the newly created ingredient.
  await withApiResponder(({ method }) => {
    if (method === "GET") return { status: 200, body: { success: true, data: product, meta: {} } };
    if (method === "POST") return { status: 200, body: { success: true, data: { id: PROFILE_ID }, meta: {} } };
    if (method === "PUT") return { status: 500, body: { detail: "boom" } };
    if (method === "DELETE") return { status: 200, body: { success: true, data: { deleted: true }, meta: {} } };
    return { status: 500, body: { detail: "unexpected" } };
  }, async ({ client, requests }) => {
    const res = await client.callTool({ name: "menu_product_convert_to_resale", arguments: { product_id: PROFILE_ID, resale_unit_weight_gr: 500 } });
    assert.equal(res.isError, true);
    const env = parseResult(res);
    assert.equal(env.error.kind, "api");
    assert.match(env.error.message, /Product update failed: Server error \(500\)/);
    assert.match(env.error.message, /was rolled back/);
    assert.deepEqual(requests.map((r) => r.method), ["GET", "POST", "PUT", "DELETE"]);
    assert.equal(requests[3].url, `/v1/agent/menu/ingredients/${PROFILE_ID}`);
    assert.match(requests[3].body.reason, /rollback: convert product/);
  });

  // Cleanup failure surfaces the orphan ingredient id for manual remediation.
  await withApiResponder(({ method }) => {
    if (method === "GET") return { status: 200, body: { success: true, data: product, meta: {} } };
    if (method === "POST") return { status: 200, body: { success: true, data: { id: PROFILE_ID }, meta: {} } };
    if (method === "PUT") return { status: 422, body: { detail: "boom" } };
    if (method === "DELETE") return { status: 500, body: { detail: "cleanup boom" } };
    return { status: 500, body: { detail: "unexpected" } };
  }, async ({ client }) => {
    const res = await client.callTool({ name: "menu_product_convert_to_resale", arguments: { product_id: PROFILE_ID, resale_unit_weight_gr: 500 } });
    assert.equal(res.isError, true);
    const env = parseResult(res);
    assert.match(env.error.message, /orphan ingredient .* remains; cleanup failed/);
  });

  // Ingredient creation failure (e.g. duplicate name) stops before product update.
  await withApiResponder(({ method }) => {
    if (method === "GET") return { status: 200, body: { success: true, data: product, meta: {} } };
    if (method === "POST") return { status: 409, body: { detail: "An ingredient named 'Cerveza Artesanal' already exists for this restaurant." } };
    return { status: 500, body: { detail: "unexpected" } };
  }, async ({ client, requests }) => {
    const res = await client.callTool({ name: "menu_product_convert_to_resale", arguments: { product_id: PROFILE_ID, resale_unit_weight_gr: 500 } });
    assert.equal(res.isError, true);
    const env = parseResult(res);
    assert.equal(env.error.kind, "api");
    assert.match(env.error.message, /Ingredient creation failed: Conflict:/);
    assert.deepEqual(requests.map((r) => r.method), ["GET", "POST"]);
  });
});

test("warehouse CRUD and category-station writes expose annotations and forward exact bodies", async () => {
  const okResponder = () => ({
    status: 200,
    body: { success: true, data: { id: PROFILE_ID, name: "Queso", unit: "und", is_active: true, scope: "tenant", can_manage: true, station_id: PROFILE_ID, category_id: PROFILE_ID }, meta: { tenantId: "t1", tokenId: "tk1" } },
  });
  const cases = [
    {
      tool: "menu_ingredient_create",
      args: {
        name: "Queso",
        unit: "und",
        type: "food",
        category: "Lacteos",
        warehouse_category_id: PROFILE_ID,
        costo_unitario: 15000,
        parent_id: PROFILE_ID,
        is_resale: false,
        unit_weight_gr: 500,
        unit_weight_unit: "gr",
        purchase_units: [{ purchase_unit: "paquete", is_default: true }],
        fields: "id,name",
      },
      method: "POST",
      path: "/v1/agent/menu/ingredients",
      body: {
        name: "Queso",
        unit: "und",
        type: "food",
        category: "Lacteos",
        warehouse_category_id: PROFILE_ID,
        costo_unitario: 15000,
        parent_id: PROFILE_ID,
        is_resale: false,
        unit_weight_gr: 500,
        unit_weight_unit: "gr",
        purchase_units: [{ purchase_unit: "paquete", is_default: true }],
      },
      command: "menu ingredient create",
      scope: "warehouse:write",
    },
    {
      tool: "menu_ingredient_update",
      args: {
        ingredient_id: PROFILE_ID,
        name: "Queso 2",
        unit: "kg",
        category: null,
        warehouse_category_id: null,
        costo_unitario: null,
        parent_id: "",
        is_resale: false,
        unit_weight_gr: 120,
        unit_weight_unit: "ml",
        purchase_units: [{ purchase_unit: "caja" }],
      },
      method: "PATCH",
      path: `/v1/agent/menu/ingredients/${PROFILE_ID}`,
      body: {
        name: "Queso 2",
        unit: "kg",
        category: null,
        warehouse_category_id: null,
        costo_unitario: null,
        parent_id: "",
        is_resale: false,
        unit_weight_gr: 120,
        unit_weight_unit: "ml",
        purchase_units: [{ purchase_unit: "caja" }],
      },
      command: "menu ingredient update",
      scope: "warehouse:write",
    },
    {
      tool: "menu_ingredient_unit_weight",
      args: { ingredient_id: PROFILE_ID, unit_weight_gr: 100 },
      method: "PATCH",
      path: `/v1/agent/menu/ingredients/${PROFILE_ID}/unit-weight`,
      body: { unit_weight_gr: 100 },
      command: "menu ingredient unit weight",
      scope: "warehouse:write",
    },
    {
      tool: "menu_warehouse_category_create",
      args: { name: "Bebidas" },
      method: "POST",
      path: "/v1/agent/menu/warehouse-categories",
      body: { name: "Bebidas" },
      command: "menu warehouse category create",
      scope: "warehouse:write",
    },
    {
      tool: "menu_warehouse_category_update",
      args: { category_id: PROFILE_ID, name: "Bebidas 2" },
      method: "PATCH",
      path: `/v1/agent/menu/warehouse-categories/${PROFILE_ID}`,
      body: { name: "Bebidas 2" },
      command: "menu warehouse category update",
      scope: "warehouse:write",
    },
    {
      tool: "menu_purchase_unit_create",
      args: {
        ingredient_id: PROFILE_ID,
        purchase_unit: "caja",
        purchase_unit_label: "Caja x12",
        conversion_factor: 12,
        unit_cost: 48000,
        is_default: true,
        is_active: true,
        notes: "Proveedor",
      },
      method: "POST",
      path: "/v1/agent/menu/purchase-units",
      body: {
        ingredient_id: PROFILE_ID,
        purchase_unit: "caja",
        purchase_unit_label: "Caja x12",
        conversion_factor: 12,
        unit_cost: 48000,
        is_default: true,
        is_active: true,
        notes: "Proveedor",
      },
      command: "menu purchase unit create",
      scope: "warehouse:write",
    },
    {
      tool: "menu_purchase_unit_update",
      args: {
        purchase_unit_id: PROFILE_ID,
        purchase_unit_label: "Caja x24",
        conversion_factor: "24",
        unit_cost: "50000",
        is_default: false,
        is_active: true,
        notes: null,
      },
      method: "PUT",
      path: `/v1/agent/menu/purchase-units/${PROFILE_ID}`,
      body: {
        purchase_unit_label: "Caja x24",
        conversion_factor: "24",
        unit_cost: "50000",
        is_default: false,
        is_active: true,
        notes: null,
      },
      command: "menu purchase unit update",
      scope: "warehouse:write",
    },
    {
      tool: "menu_category_station_set",
      args: { category_id: PROFILE_ID, station_id: PROFILE_ID },
      method: "POST",
      path: `/v1/agent/menu/stations/categories/${PROFILE_ID}`,
      body: { station_id: PROFILE_ID },
      command: "menu category station set",
      scope: "warehouse:write",
    },
  ];

  await withApiResponder(okResponder, async ({ client, requests }) => {
    const { tools } = await client.listTools();
    const writeTools = [
      "menu_ingredient_create",
      "menu_ingredient_update",
      "menu_ingredient_archive",
      "menu_ingredient_restore",
      "menu_ingredient_unit_weight",
      "menu_ingredient_delete",
      "menu_warehouse_category_create",
      "menu_warehouse_category_update",
      "menu_warehouse_category_archive",
      "menu_purchase_unit_create",
      "menu_purchase_unit_update",
      "menu_purchase_unit_delete",
      "menu_category_station_set",
      "menu_category_station_delete",
    ];
    const destructive = new Set(["menu_ingredient_delete", "menu_purchase_unit_delete", "menu_category_station_delete"]);
    for (const name of writeTools) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, `missing tool ${name}`);
      assert.equal(tool.annotations?.readOnlyHint, false, `${name} readOnlyHint`);
      assert.equal(tool.annotations?.destructiveHint, destructive.has(name), `${name} destructiveHint`);
    }

    for (const c of cases) {
      requests.length = 0;
      const res = await client.callTool({ name: c.tool, arguments: c.args });
      assert.notEqual(res.isError, true, `${c.tool} failed: ${JSON.stringify(res)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      assert.equal(requests[0].method, c.method, `${c.tool} method`);
      assert.equal(requests[0].url, c.path, `${c.tool} path`);
      assert.deepEqual(requests[0].body, c.body, `${c.tool} body`);
      const env = parseResult(res);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.ok, true);
      assert.equal(env.command, c.command);
      assert.equal(env.method, c.method);
      assert.equal(env.scope, c.scope);
    }
  });
});

test("warehouse archive/restore/delete require reason + confirm:true and support dry_run", async () => {
  const gated = [
    { tool: "menu_ingredient_archive", idKey: "ingredient_id", method: "PATCH", path: `/v1/agent/menu/ingredients/${PROFILE_ID}/archive`, command: "menu ingredient archive" },
    { tool: "menu_ingredient_restore", idKey: "ingredient_id", method: "PATCH", path: `/v1/agent/menu/ingredients/${PROFILE_ID}/restore`, command: "menu ingredient restore" },
    { tool: "menu_ingredient_delete", idKey: "ingredient_id", method: "DELETE", path: `/v1/agent/menu/ingredients/${PROFILE_ID}`, command: "menu ingredient delete" },
    { tool: "menu_warehouse_category_archive", idKey: "category_id", method: "PATCH", path: `/v1/agent/menu/warehouse-categories/${PROFILE_ID}/archive`, command: "menu warehouse category archive" },
    { tool: "menu_purchase_unit_delete", idKey: "purchase_unit_id", method: "DELETE", path: `/v1/agent/menu/purchase-units/${PROFILE_ID}`, command: "menu purchase unit delete" },
    { tool: "menu_category_station_delete", idKey: "category_id", method: "DELETE", path: `/v1/agent/menu/stations/categories/${PROFILE_ID}`, command: "menu category station delete" },
  ];

  await withApiResponder(() => ({ status: 200, body: { success: true, data: { id: PROFILE_ID }, meta: { tenantId: "t1", tokenId: "tk1" } } }), async ({ client, requests }) => {
    for (const c of gated) {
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
        assert.equal(err.command, c.command);
        assert.equal(err.error.kind, "validation");
        assert.equal(requests.length, 0, `${c.tool} should make no API call on validation error`);
      }

      const dry = await client.callTool({ name: c.tool, arguments: { [c.idKey]: PROFILE_ID, reason: "limpieza", confirm: true, dry_run: true } });
      assert.notEqual(dry.isError, true, `${c.tool} dry_run failed: ${JSON.stringify(dry)}`);
      const dryOut = parseResult(dry);
      assert.equal(dryOut.dry_run, true);
      assert.equal(dryOut.method, c.method);
      assert.equal(dryOut.path, c.path);
      assert.deepEqual(dryOut.body, { reason: "limpieza" });
      assert.equal(requests.length, 0, `${c.tool} dry_run should make no API call`);

      const ok = await client.callTool({ name: c.tool, arguments: { [c.idKey]: PROFILE_ID, reason: "limpieza", confirm: true } });
      assert.notEqual(ok.isError, true, `${c.tool} failed: ${JSON.stringify(ok)}`);
      assert.equal(requests.length, 1, `${c.tool} should make one request`);
      assert.equal(requests[0].method, c.method, `${c.tool} method`);
      assert.equal(requests[0].url, c.path, `${c.tool} path`);
      assert.deepEqual(requests[0].body, { reason: "limpieza" }, `${c.tool} body`);
      const env = parseResult(ok);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.ok, true);
      assert.equal(env.command, c.command);
      assert.equal(env.scope, "warehouse:write");
      requests.length = 0;
    }
  });
});

test("warehouse writes validate UUIDs/required fields and dry_run returns planned body without API call", async () => {
  await withApiResponder(() => ({ status: 200, body: { success: true, data: { id: PROFILE_ID }, meta: {} } }), async ({ client, requests }) => {
    const invalid = [
      ["menu_ingredient_create", {}],
      ["menu_ingredient_create", { name: "   ", unit: "kg" }],
      ["menu_ingredient_create", { name: "Queso" }],
      ["menu_ingredient_create", { name: "Queso", unit: "kg", warehouse_category_id: "nope" }],
      ["menu_ingredient_create", { name: "Queso", unit: "kg", parent_id: "bad" }],
      ["menu_ingredient_create", { name: "Queso", unit: "kg", purchase_units: [{ purchase_unit: "  " }] }],
      ["menu_ingredient_update", { ingredient_id: "bad", name: "Q" }],
      ["menu_ingredient_update", { ingredient_id: PROFILE_ID, parent_id: "bad" }],
      ["menu_ingredient_unit_weight", { ingredient_id: "bad", unit_weight_gr: 1 }],
      ["menu_ingredient_unit_weight", { ingredient_id: PROFILE_ID }],
      ["menu_warehouse_category_create", { name: "  " }],
      ["menu_warehouse_category_update", { category_id: "bad", name: "Bebidas" }],
      ["menu_warehouse_category_update", { category_id: PROFILE_ID, name: "" }],
      ["menu_purchase_unit_create", { ingredient_id: "bad", purchase_unit: "caja", purchase_unit_label: "Caja", conversion_factor: 12 }],
      ["menu_purchase_unit_create", { ingredient_id: PROFILE_ID, purchase_unit: "", purchase_unit_label: "Caja", conversion_factor: 12 }],
      ["menu_purchase_unit_create", { ingredient_id: PROFILE_ID, purchase_unit: "caja", purchase_unit_label: "", conversion_factor: 12 }],
      ["menu_purchase_unit_create", { ingredient_id: PROFILE_ID, purchase_unit: "caja", purchase_unit_label: "Caja" }],
      ["menu_purchase_unit_update", { purchase_unit_id: "bad", notes: "x" }],
      ["menu_purchase_unit_delete", { purchase_unit_id: "bad", reason: "limpieza", confirm: true }],
      ["menu_category_station_set", { category_id: "bad", station_id: PROFILE_ID }],
      ["menu_category_station_set", { category_id: PROFILE_ID, station_id: "bad" }],
      ["menu_category_station_delete", { category_id: "bad", reason: "limpieza", confirm: true }],
    ];

    for (const [tool, args] of invalid) {
      const res = await client.callTool({ name: tool, arguments: args });
      assert.equal(res.isError, true, `${tool} should reject ${JSON.stringify(args)}`);
      const env = parseResult(res);
      assert.equal(env.schema_version, "waro.agent.v1");
      assert.equal(env.ok, false);
      assert.equal(env.command, tool.replace(/_/g, " "));
      assert.equal(env.error.kind, "validation");
      assert.equal(requests.length, 0, `${tool} should make no API call on validation error`);
    }

    const dryRuns = [
      { tool: "menu_ingredient_create", args: { name: "Queso", unit: "kg", dry_run: true }, method: "POST", path: "/v1/agent/menu/ingredients", body: { name: "Queso", unit: "kg" } },
      { tool: "menu_ingredient_update", args: { ingredient_id: PROFILE_ID, name: "Queso 2", dry_run: true }, method: "PATCH", path: `/v1/agent/menu/ingredients/${PROFILE_ID}`, body: { name: "Queso 2" } },
      { tool: "menu_ingredient_unit_weight", args: { ingredient_id: PROFILE_ID, unit_weight_gr: null, dry_run: true }, method: "PATCH", path: `/v1/agent/menu/ingredients/${PROFILE_ID}/unit-weight`, body: { unit_weight_gr: null } },
      { tool: "menu_warehouse_category_create", args: { name: "Bebidas", dry_run: true }, method: "POST", path: "/v1/agent/menu/warehouse-categories", body: { name: "Bebidas" } },
      { tool: "menu_warehouse_category_update", args: { category_id: PROFILE_ID, name: "Bebidas 2", dry_run: true }, method: "PATCH", path: `/v1/agent/menu/warehouse-categories/${PROFILE_ID}`, body: { name: "Bebidas 2" } },
      { tool: "menu_purchase_unit_create", args: { ingredient_id: PROFILE_ID, purchase_unit: "caja", purchase_unit_label: "Caja x12", conversion_factor: 12, dry_run: true }, method: "POST", path: "/v1/agent/menu/purchase-units", body: { ingredient_id: PROFILE_ID, purchase_unit: "caja", purchase_unit_label: "Caja x12", conversion_factor: 12 } },
      { tool: "menu_purchase_unit_update", args: { purchase_unit_id: PROFILE_ID, purchase_unit_label: "Caja x24", dry_run: true }, method: "PUT", path: `/v1/agent/menu/purchase-units/${PROFILE_ID}`, body: { purchase_unit_label: "Caja x24" } },
      { tool: "menu_category_station_set", args: { category_id: PROFILE_ID, station_id: PROFILE_ID, dry_run: true }, method: "POST", path: `/v1/agent/menu/stations/categories/${PROFILE_ID}`, body: { station_id: PROFILE_ID } },
    ];

    for (const c of dryRuns) {
      requests.length = 0;
      const res = await client.callTool({ name: c.tool, arguments: c.args });
      assert.notEqual(res.isError, true, `${c.tool} dry_run failed: ${JSON.stringify(res)}`);
      const out = parseResult(res);
      assert.equal(out.dry_run, true);
      assert.equal(out.method, c.method, `${c.tool} dry_run method`);
      assert.equal(out.path, c.path, `${c.tool} dry_run path`);
      assert.deepEqual(out.body, c.body, `${c.tool} dry_run body`);
      assert.equal(requests.length, 0, `${c.tool} dry_run should make no API call`);
    }

    const badFields = await client.callTool({ name: "menu_ingredient_create", arguments: { name: "Queso", unit: "kg", fields: "id,bogus", dry_run: true } });
    assert.equal(badFields.isError, true);
    const fieldsEnv = parseResult(badFields);
    assert.equal(fieldsEnv.error.kind, "validation");
    assert.match(fieldsEnv.error.message, /unknown field 'bogus'/);
    assert.equal(requests.length, 0);
  });
});

test("warehouse writes map 403 scope, 409 conflicts, 422 and quota to readable envelopes", async () => {
  const cases = [
    {
      status: 403,
      body: { error: true, message: "API key no tiene el permiso requerido: warehouse:write" },
      tool: "menu_ingredient_create",
      args: { name: "Queso", unit: "kg" },
      kind: "api",
      pattern: /Insufficient scope: API key no tiene el permiso requerido: warehouse:write/,
    },
    {
      status: 409,
      body: { detail: "Ingredient is already archived" },
      tool: "menu_ingredient_archive",
      args: { ingredient_id: PROFILE_ID, reason: "limpieza", confirm: true },
      kind: "api",
      pattern: /Conflict: Ingredient is already archived/,
    },
    {
      status: 422,
      body: { detail: [{ loc: ["body", "unit"], msg: "Invalid unit", type: "value_error" }] },
      tool: "menu_ingredient_create",
      args: { name: "Queso", unit: "kg" },
      kind: "validation",
      pattern: /Invalid request: body\.unit: Invalid unit/,
    },
    {
      status: 429,
      body: { error: true, message: "Límite del plan alcanzado", details: { code: "quota_exceeded", resource: "tenant_ingredients" } },
      tool: "menu_ingredient_create",
      args: { name: "Queso", unit: "kg" },
      kind: "api",
      pattern: /Plan quota exceeded: Límite del plan alcanzado \(tenant_ingredients\)/,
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
