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

test("batch 2 read contracts match real payload shapes", () => {
  const expected = [
    {
      command: "inventory stock",
      method: "POST",
      path: "/v1/inventory/stock",
      scope: "inventory:read",
      shape: "data_rows",
      rowPath: "data",
      paginates: true,
      fields: ["current_stock", "minimum_stock", "status", "unit_cost"],
    },
    {
      command: "inventory movements",
      method: "POST",
      path: "/v1/inventory/movements",
      scope: "inventory:read",
      shape: "data_rows",
      rowPath: "data",
      paginates: true,
      fields: ["movement_type", "quantity_change", "reference_number", "new_stock"],
    },
    {
      command: "purchases direct",
      method: "POST",
      path: "/v1/purchases/direct",
      scope: "purchases:read",
      shape: "data_rows",
      rowPath: "data",
      paginates: false,
      fields: ["purchase_number", "is_direct_entry", "supplier_id", "total_amount"],
    },
    {
      command: "suppliers list",
      method: "POST",
      path: "/v1/suppliers",
      scope: "suppliers:read",
      shape: "data_rows",
      rowPath: "data",
      paginates: true,
      fields: ["name", "tax_id", "phone", "is_active"],
    },
    {
      command: "restaurant profile",
      method: "GET",
      path: "/v1/restaurant",
      scope: "read",
      shape: "data_object",
      rowPath: "data",
      paginates: false,
      fields: ["display_name", "phone_number", "business_hours", "public_ordering_status"],
    },
    {
      command: "menu public",
      method: "GET",
      path: "/v1/menu",
      scope: "read",
      shape: "data_object",
      rowPath: "data",
      paginates: false,
      fields: ["restaurant_name", "categories", "products"],
    },
    {
      command: "product detail",
      method: "GET",
      path: "/v1/product/{product_id}",
      scope: "read",
      shape: "data_object",
      rowPath: "data",
      paginates: false,
      fields: ["id", "name", "price", "modifier_groups", "is_available_online"],
    },
  ];

  for (const item of expected) {
    const contract = contractFor(item.command);
    assert.ok(contract, `missing contract ${item.command}`);
    assert.equal(contract.method, item.method, `${item.command} method`);
    assert.equal(contract.path, item.path, `${item.command} path`);
    assert.equal(contract.scope, item.scope, `${item.command} scope`);
    assert.equal(contract.shape, item.shape, `${item.command} shape`);
    assert.equal(contract.rowPath, item.rowPath, `${item.command} rowPath`);
    assert.equal(contract.paginates, item.paginates, `${item.command} paginates`);
    for (const field of item.fields) {
      assert.ok(contract.fields.includes(field), `${item.command} missing field ${field}`);
    }
  }

  const suppliers = contractFor("suppliers list");
  assert.equal(suppliers.fields.includes("access_token"), false);
});

test("agent metrics overview contract matches real payload shape", () => {
  const contract = contractFor("agent metrics overview");
  assert.ok(contract, "missing contract agent metrics overview");
  assert.equal(contract.method, "POST");
  assert.equal(contract.path, "/v1/agent/metrics/overview");
  assert.equal(contract.scope, "read");
  assert.equal(contract.shape, "data_object");
  assert.equal(contract.rowPath, "data");
  assert.equal(contract.paginates, false);
  for (const field of ["period", "sales", "margin", "customers", "inventory", "alerts", "quality", "deltas"]) {
    assert.ok(contract.fields.includes(field), `agent metrics overview missing field ${field}`);
  }
  assert.deepEqual(contract.topLevelKeys, ["data", "meta", "success"]);
  assert.deepEqual(contract.defaultFields, ["data", "meta", "success"]);
});

test("agent menu CRUD contracts use menu:read/menu:write scopes and exact paths", () => {
  const expected = [
    { command: "menu categories list", method: "GET", path: "/v1/agent/menu/categories", scope: "menu:read", shape: "data_rows" },
    { command: "menu check name", method: "GET", path: "/v1/agent/menu/check-name", scope: "menu:read", shape: "data_object" },
    { command: "menu category delete impact", method: "GET", path: "/v1/agent/menu/categories/{category_id}/delete-impact", scope: "menu:read", shape: "data_object" },
    { command: "menu product create", method: "POST", path: "/v1/agent/menu/products", scope: "menu:write" },
    { command: "menu product update", method: "PUT", path: "/v1/agent/menu/products/{product_id}", scope: "menu:write" },
    { command: "menu product delete", method: "DELETE", path: "/v1/agent/menu/products/{product_id}", scope: "menu:write" },
    { command: "menu category create", method: "POST", path: "/v1/agent/menu/categories", scope: "menu:write" },
    { command: "menu category update", method: "PUT", path: "/v1/agent/menu/categories/{category_id}", scope: "menu:write" },
    { command: "menu category delete", method: "DELETE", path: "/v1/agent/menu/categories/{category_id}", scope: "menu:write" },
    { command: "menu modifier group create", method: "POST", path: "/v1/agent/menu/modifier-groups", scope: "menu:write" },
    { command: "menu modifier group update", method: "PUT", path: "/v1/agent/menu/modifier-groups/{group_id}", scope: "menu:write" },
    { command: "menu modifier group delete", method: "DELETE", path: "/v1/agent/menu/modifier-groups/{group_id}", scope: "menu:write" },
    { command: "menu recipe base create", method: "POST", path: "/v1/agent/menu/recipe-bases", scope: "menu:write" },
    { command: "menu recipe base update", method: "PUT", path: "/v1/agent/menu/recipe-bases/{recipe_base_id}", scope: "menu:write" },
    { command: "menu recipe base delete", method: "DELETE", path: "/v1/agent/menu/recipe-bases/{recipe_base_id}", scope: "menu:write" },
  ];

  for (const item of expected) {
    const contract = contractFor(item.command);
    assert.ok(contract, `missing contract ${item.command}`);
    assert.equal(contract.method, item.method, `${item.command} method`);
    assert.equal(contract.path, item.path, `${item.command} path`);
    assert.equal(contract.scope, item.scope, `${item.command} scope`);
    if (item.shape) assert.equal(contract.shape, item.shape, `${item.command} shape`);
    assert.equal(contract.paginates, false, `${item.command} paginates`);
  }

  const menuContracts = CONTRACTS.filter((c) => c.path.startsWith("/v1/agent/menu/"));
  assert.equal(menuContracts.length, 49);
  for (const contract of menuContracts) {
    assert.deepEqual(contract.topLevelKeys, ["data", "meta", "success"], `${contract.command} topLevelKeys`);
  }
});

test("warehouse CRUD and category-station write contracts use warehouse:write and exact paths", () => {
  const expected = [
    { command: "menu ingredient create", method: "POST", path: "/v1/agent/menu/ingredients", fields: ["id", "name", "unit", "type", "category", "is_resale", "unit_weight_gr"] },
    { command: "menu ingredient update", method: "PATCH", path: "/v1/agent/menu/ingredients/{ingredient_id}", fields: ["id", "name", "unit", "category", "warehouse_category_id", "unit_weight_unit"] },
    { command: "menu ingredient archive", method: "PATCH", path: "/v1/agent/menu/ingredients/{ingredient_id}/archive", fields: ["archived", "removed"] },
    { command: "menu ingredient restore", method: "PATCH", path: "/v1/agent/menu/ingredients/{ingredient_id}/restore", fields: ["restored"] },
    { command: "menu ingredient unit weight", method: "PATCH", path: "/v1/agent/menu/ingredients/{ingredient_id}/unit-weight", fields: ["ingredient_id", "unit_weight_gr"] },
    { command: "menu ingredient delete", method: "DELETE", path: "/v1/agent/menu/ingredients/{ingredient_id}", fields: ["deleted_id", "resale_products_deactivated"] },
    { command: "menu warehouse category create", method: "POST", path: "/v1/agent/menu/warehouse-categories", fields: ["id", "name", "scope", "is_active", "can_manage"] },
    { command: "menu warehouse category update", method: "PATCH", path: "/v1/agent/menu/warehouse-categories/{category_id}", fields: ["id", "name", "scope", "is_active", "can_manage"] },
    { command: "menu warehouse category archive", method: "PATCH", path: "/v1/agent/menu/warehouse-categories/{category_id}/archive", fields: ["id", "name", "is_active"] },
    { command: "menu purchase unit create", method: "POST", path: "/v1/agent/menu/purchase-units", fields: ["id", "ingredient_id", "purchase_unit", "purchase_unit_label", "conversion_factor", "unit_cost", "is_default", "is_active"] },
    { command: "menu purchase unit update", method: "PUT", path: "/v1/agent/menu/purchase-units/{purchase_unit_id}", fields: ["id", "ingredient_id", "purchase_unit", "purchase_unit_label", "conversion_factor", "unit_cost"] },
    { command: "menu purchase unit delete", method: "DELETE", path: "/v1/agent/menu/purchase-units/{purchase_unit_id}", fields: ["message"] },
    { command: "menu category station set", method: "POST", path: "/v1/agent/menu/stations/categories/{category_id}", fields: ["category_id", "station_id", "tenant_id"] },
    { command: "menu category station delete", method: "DELETE", path: "/v1/agent/menu/stations/categories/{category_id}", fields: ["message"] },
  ];

  for (const item of expected) {
    const contract = contractFor(item.command);
    assert.ok(contract, `missing contract ${item.command}`);
    assert.equal(contract.method, item.method, `${item.command} method`);
    assert.equal(contract.path, item.path, `${item.command} path`);
    assert.equal(contract.scope, "warehouse:write", `${item.command} scope`);
    assert.equal(contract.shape, "data_object", `${item.command} shape`);
    assert.equal(contract.rowPath, "data", `${item.command} rowPath`);
    assert.equal(contract.paginates, false, `${item.command} paginates`);
    assert.deepEqual(contract.topLevelKeys, ["data", "meta", "success"], `${item.command} topLevelKeys`);
    assert.ok(contract.defaultFields.length > 0, `${item.command} defaultFields`);
    assert.equal(contract.defaultFields.every((f) => contract.fields.includes(f)), true, `${item.command} defaultFields subset`);
    for (const field of item.fields) {
      assert.ok(contract.fields.includes(field), `${item.command} missing field ${field}`);
    }
  }

  // The merged API exposes category-station set/clear via POST and delete with reason via DELETE.
  assert.equal(contractFor("menu category station set").path, contractFor("menu category station delete").path);
  assert.equal(contractFor("menu category station set").method, "POST");
  assert.equal(contractFor("menu category station delete").method, "DELETE");
});

test("agent menu read contracts cover list filters and get/stats tools", () => {
  const expected = [
    { command: "menu products", method: "GET", path: "/v1/agent/menu/products", scope: "menu:read", shape: "data_rows", paginates: true },
    { command: "menu recipes", method: "GET", path: "/v1/agent/menu/recipe-bases", scope: "menu:read", shape: "data_rows", paginates: true },
    { command: "menu modifiers", method: "GET", path: "/v1/agent/menu/modifier-groups", scope: "menu:read", shape: "data_rows", paginates: true },
    { command: "menu product get", method: "GET", path: "/v1/agent/menu/products/{product_id}", scope: "menu:read", shape: "data_object", paginates: false },
    { command: "menu product stats", method: "GET", path: "/v1/agent/menu/products/stats", scope: "menu:read", shape: "data_object", paginates: false },
    { command: "menu modifier group get", method: "GET", path: "/v1/agent/menu/modifier-groups/{group_id}", scope: "menu:read", shape: "data_object", paginates: false },
    { command: "menu modifier group stats", method: "GET", path: "/v1/agent/menu/modifier-groups/stats/summary", scope: "menu:read", shape: "data_object", paginates: false },
    { command: "menu recipe base get", method: "GET", path: "/v1/agent/menu/recipe-bases/{recipe_base_id}", scope: "menu:read", shape: "data_object", paginates: false },
  ];

  for (const item of expected) {
    const contract = contractFor(item.command);
    assert.ok(contract, `missing contract ${item.command}`);
    assert.equal(contract.method, item.method, `${item.command} method`);
    assert.equal(contract.path, item.path, `${item.command} path`);
    assert.equal(contract.scope, item.scope, `${item.command} scope`);
    assert.equal(contract.shape, item.shape, `${item.command} shape`);
    assert.equal(contract.paginates, item.paginates, `${item.command} paginates`);
    assert.deepEqual(contract.topLevelKeys, ["data", "meta", "success"], `${item.command} topLevelKeys`);
  }

  assert.ok(contractFor("menu products").fields.includes("is_available_table_qr"));
  assert.ok(contractFor("menu modifiers").fields.includes("is_active"));
  assert.ok(contractFor("menu recipes").fields.includes("rendimiento_total"));
  assert.ok(contractFor("menu product get").fields.includes("kitchen_name"));
  assert.ok(contractFor("menu product stats").fields.includes("avg_margin"));
  assert.ok(contractFor("menu modifier group get").fields.includes("products"));
  assert.ok(contractFor("menu modifier group stats").fields.includes("products_with_modifiers"));
  assert.ok(contractFor("menu recipe base get").fields.includes("unidad_rendimiento"));

  // Agent menu list responses do not define archived/message/deleted.
  for (const key of ["archived", "message"]) {
    assert.equal(contractFor("menu products").fields.includes(key), false, `menu products should not allow ${key}`);
  }
  for (const key of ["deleted", "message"]) {
    assert.equal(contractFor("menu recipes").fields.includes(key), false, `menu recipes should not allow ${key}`);
  }
  for (const key of ["archived", "deleted", "message"]) {
    assert.equal(contractFor("menu modifiers").fields.includes(key), false, `menu modifiers should not allow ${key}`);
  }
});

test("support catalog read and product image/convert contracts use confirmed API paths and scopes", () => {
  const expected = [
    { command: "menu stations list", method: "GET", path: "/v1/agent/menu/stations", scope: "menu:read", shape: "data_rows", paginates: false, fields: ["id", "name", "kitchen_name"] },
    { command: "menu category station list", method: "GET", path: "/v1/agent/menu/stations/categories", scope: "menu:read", shape: "data_rows", paginates: false, fields: ["category_id", "category_name", "station_id", "station_name"] },
    { command: "menu tax config get", method: "GET", path: "/v1/agent/menu/tax-config", scope: "menu:read", shape: "data_object", paginates: false, fields: ["inc_applicable", "inc_rate", "iva_applicable", "iva_rate", "tax_lines"] },
    { command: "menu ingredients list", method: "GET", path: "/v1/agent/menu/ingredients", scope: "menu:read", shape: "data_rows", paginates: true, fields: ["id", "name", "unit", "type", "category", "is_resale", "unit_weight_gr"] },
    { command: "menu ingredient get", method: "GET", path: "/v1/agent/menu/ingredients/{ingredient_id}", scope: "menu:read", shape: "data_object", paginates: false, fields: ["id", "name", "unit", "type", "category", "is_resale", "is_active"] },
    { command: "menu ingredient match", method: "GET", path: "/v1/agent/menu/ingredients/match", scope: "menu:read", shape: "data_object", paginates: false, fields: ["id", "name", "unit", "type", "unit_weight_gr", "score"] },
    { command: "menu ingredient variants", method: "GET", path: "/v1/agent/menu/ingredients/{ingredient_id}/variants", scope: "menu:read", shape: "data_rows", paginates: false, fields: ["id", "name", "unit", "category", "type"] },
    { command: "menu warehouse categories list", method: "GET", path: "/v1/agent/menu/warehouse-categories", scope: "warehouse:read", shape: "data_rows", paginates: false, fields: ["id", "name", "scope", "is_active", "ingredient_count"] },
    { command: "menu purchase units by ingredient", method: "GET", path: "/v1/agent/menu/purchase-units/by-ingredient/{ingredient_id}", scope: "warehouse:read", shape: "data_rows", paginates: false, fields: ["id", "purchase_unit", "purchase_unit_label", "conversion_factor", "is_default"] },
    { command: "menu incomplete resale list", method: "GET", path: "/v1/agent/menu/incomplete-resale", scope: "warehouse:read", shape: "data_rows", paginates: false, fields: ["id", "name", "unit", "needs_product"] },
    { command: "menu product set image", method: "POST", path: "/v1/agent/menu/products/upload-image", scope: "menu:write", shape: "data_object", paginates: false, fields: ["url"] },
    { command: "menu product convert to resale", method: "PUT", path: "/v1/agent/menu/products/{product_id}", scope: "warehouse:write+menu:write", shape: "data_object", paginates: false, fields: ["id", "name", "is_resale", "ingredients", "resale_ingredient_id"] },
  ];

  for (const item of expected) {
    const contract = contractFor(item.command);
    assert.ok(contract, `missing contract ${item.command}`);
    assert.equal(contract.method, item.method, `${item.command} method`);
    assert.equal(contract.path, item.path, `${item.command} path`);
    assert.equal(contract.scope, item.scope, `${item.command} scope`);
    assert.equal(contract.shape, item.shape, `${item.command} shape`);
    assert.equal(contract.rowPath, "data", `${item.command} rowPath`);
    assert.equal(contract.paginates, item.paginates, `${item.command} paginates`);
    assert.deepEqual(contract.topLevelKeys, ["data", "meta", "success"], `${item.command} topLevelKeys`);
    for (const field of item.fields) {
      assert.ok(contract.fields.includes(field), `${item.command} missing field ${field}`);
    }
    assert.ok(contract.defaultFields.length > 0, `${item.command} defaultFields`);
    assert.equal(contract.defaultFields.every((f) => contract.fields.includes(f)), true, `${item.command} defaultFields subset of fields`);
  }

  // Ingredient reads use menu:read per the merged API (warehouse:read is rejected there);
  // warehouse categories/purchase-units/incomplete-resale accept warehouse:read (and menu:read).
  for (const command of ["menu ingredients list", "menu ingredient get", "menu ingredient match", "menu ingredient variants"]) {
    assert.equal(contractFor(command).scope, "menu:read", `${command} scope`);
  }
  for (const command of ["menu warehouse categories list", "menu purchase units by ingredient", "menu incomplete resale list"]) {
    assert.equal(contractFor(command).scope, "warehouse:read", `${command} scope`);
  }
  assert.deepEqual(contractFor("menu product set image").defaultFields, ["url"]);
  assert.match(contractFor("menu product convert to resale").description, /menu\/ingredients/);
  assert.match(contractFor("menu product convert to resale").description, /menu\/products\/\{product_id\}/);
});
