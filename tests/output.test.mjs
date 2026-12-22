import test from "node:test";
import assert from "node:assert/strict";
import { contractFor } from "../build/contracts.js";
import { toAgentJson, toAgentError, errorKind } from "../build/output.js";

function contract(command) {
  const c = contractFor(command);
  assert.ok(c, `missing contract ${command}`);
  return c;
}

test("data_rows: fields filters rows and applied_fields reflects it", () => {
  const value = {
    success: true,
    data: [
      { id: "o1", status: "completed", totalAmount: 100, customer: "Ana", secret: "x" },
      { id: "o2", status: "pending", totalAmount: 20, customer: "Luis", secret: "y" },
    ],
    pagination: { limit: 50, offset: 0, total: 2, hasMore: false },
  };
  const env = toAgentJson(contract("sales list"), value, "id, status");
  assert.equal(env.schema_version, "waro.agent.v1");
  assert.deepEqual(env.applied_fields, ["id", "status"]);
  assert.deepEqual(env.rows, [
    { id: "o1", status: "completed" },
    { id: "o2", status: "pending" },
  ]);
  assert.deepEqual(env.pagination, { limit: 50, offset: 0, total: 2, hasMore: false });
  assert.equal(JSON.stringify(env).includes("secret"), false);
  assert.equal(env.data, null);
});

test("data_object: fields trims both rows and data", () => {
  const value = {
    success: true,
    data: { totalSales: 1000, totalOrders: 5, avgTicket: 200, secret: "leak" },
  };
  const env = toAgentJson(contract("sales metrics"), value, "totalSales,avgTicket");
  assert.deepEqual(env.rows, [{ totalSales: 1000, avgTicket: 200 }]);
  assert.deepEqual(env.data, { totalSales: 1000, avgTicket: 200 });
  assert.equal(JSON.stringify(env).includes("secret"), false);
});

test("nested_rows: fields trims nested rows inside rows and data", () => {
  const value = {
    success: true,
    data: {
      menu_items: [
        { id: "p1", name: "Brownie", price: 8000, secret: "leak" },
        { id: "p2", name: "Cafe", price: 5000, secret: "leak" },
      ],
      summary: { secret_summary: true },
    },
  };
  const env = toAgentJson(contract("analytics menu"), value, "id,name");
  assert.deepEqual(env.rows, [
    { id: "p1", name: "Brownie" },
    { id: "p2", name: "Cafe" },
  ]);
  assert.deepEqual(env.data.menu_items, [
    { id: "p1", name: "Brownie" },
    { id: "p2", name: "Cafe" },
  ]);
  assert.equal(JSON.stringify(env).includes("secret"), false);
});

test("top_level_rows: fields filters rows, data keeps pagination metadata", () => {
  const value = {
    items: [{ id: "o1", orderNumber: 7, totalAmount: 30000, status: "completed" }],
    limit: 50,
    offset: 0,
    total: 1,
  };
  const env = toAgentJson(contract("customers orders"), value, "id,totalAmount");
  assert.deepEqual(env.rows, [{ id: "o1", totalAmount: 30000 }]);
  assert.deepEqual(env.data, { limit: 50, offset: 0, total: 1 });
  assert.deepEqual(env.pagination, { limit: 50, offset: 0, total: 1 });
});

test("top_level_object: customer-summary fields trim rows and data", () => {
  const value = {
    profile_id: "p1",
    current_balance: 120,
    lifetime_earned: 300,
    lifetime_spent: 180,
    recent_transactions: [{ id: "t1", waros_amount: 10, description: "compra" }],
  };
  const env = toAgentJson(contract("waros customer-summary"), value, "profile_id,current_balance");
  assert.deepEqual(env.rows, [{ profile_id: "p1", current_balance: 120 }]);
  assert.deepEqual(env.data, { profile_id: "p1", current_balance: 120 });
  assert.equal("recent_transactions" in env.rows[0], false);
  assert.equal("recent_transactions" in env.data, false);
});

test("balances_map: fields filters computed rows", () => {
  const value = { balances: { "p-1": 50, "p-2": 0 } };
  const env = toAgentJson(contract("waros balances"), value, "profile_id");
  assert.deepEqual(env.rows, [{ profile_id: "p-1" }, { profile_id: "p-2" }]);
});

test("queries_run: rows = data.rows array and data = {columns, meta} without rows", () => {
  const value = {
    success: true,
    data: {
      rows: [
        { product: "Brownie", revenue: 90000, secret: "leak" },
        { product: "Cafe", revenue: 40000, secret: "leak" },
      ],
      columns: [{ name: "product" }, { name: "revenue" }],
      meta: { dataset: "sales_items", row_count: 2 },
      limitations: ["demo"],
    },
  };
  const full = toAgentJson(contract("queries run"), value);
  assert.ok(Array.isArray(full.rows));
  assert.equal(full.rows.length, 2);
  assert.deepEqual(full.data, {
    columns: value.data.columns,
    meta: value.data.meta,
  });
  assert.equal("rows" in full.data, false);
  assert.equal(full.applied_fields, null);

  const trimmed = toAgentJson(contract("queries run"), value, "product,revenue");
  assert.deepEqual(trimmed.rows, [
    { product: "Brownie", revenue: 90000 },
    { product: "Cafe", revenue: 40000 },
  ]);
  assert.deepEqual(trimmed.applied_fields, ["product", "revenue"]);
  assert.equal(JSON.stringify(trimmed).includes("secret"), false);
  assert.equal("rows" in trimmed.data, false);
});

test("queries_schema: rows come from data.datasets", () => {
  const value = {
    success: true,
    data: { datasets: [{ name: "sales_items", label: "Ventas", secret: "leak" }] },
  };
  const env = toAgentJson(contract("queries schema"), value, "name,label");
  assert.deepEqual(env.rows, [{ name: "sales_items", label: "Ventas" }]);
  assert.deepEqual(env.data, { datasets: [{ name: "sales_items", label: "Ventas" }] });
  assert.equal(JSON.stringify(env).includes("secret"), false);
});

test("pagination is null for non-paginating contracts", () => {
  const env = toAgentJson(contract("sales metrics"), { data: { totalSales: 1 }, success: true });
  assert.equal(env.pagination, null);
});

test("error envelope keeps waro.agent.v1 shape", () => {
  const err = toAgentError("sales list", "unknown field 'x'", errorKind("unknown field 'x'"));
  assert.equal(err.ok, false);
  assert.equal(err.schema_version, "waro.agent.v1");
  assert.equal(err.error.kind, "validation");
});
