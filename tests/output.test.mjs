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

test("data_rows: agent envelope pagination falls back to meta {total, page, limit}", () => {
  const value = {
    success: true,
    data: [{ id: "p1", name: "Pizza", price: 12000, is_available: true }],
    meta: { tenantId: "tenant-1", tokenId: "token-1", total: 120, page: 2, limit: 50 },
  };
  const env = toAgentJson(contract("menu products"), value);
  assert.deepEqual(env.rows, [{ id: "p1", name: "Pizza", price: 12000, is_available: true }]);
  assert.equal(env.data, null);
  assert.deepEqual(env.pagination, { limit: 50, page: 2, total: 120, hasMore: true });

  const lastPage = toAgentJson(contract("menu products"), {
    ...value,
    meta: { ...value.meta, total: 100 },
  });
  assert.deepEqual(lastPage.pagination, { limit: 50, page: 2, total: 100, hasMore: false });

  const firstPage = toAgentJson(contract("menu recipes"), {
    success: true,
    data: [{ id: "r1", name: "Masa" }],
    meta: { tenantId: "tenant-1", tokenId: "token-1", total: 3, page: 1, limit: 50 },
  });
  assert.deepEqual(firstPage.rows, [{ id: "r1", name: "Masa" }]);
  assert.deepEqual(firstPage.pagination, { limit: 50, page: 1, total: 3, hasMore: false });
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

test("analytics food-cost: data_object envelope exposes period comparison and benchmark", () => {
  const value = {
    success: true,
    data: {
      current_period: {
        food_cost_pct: 31.5,
        food_cost_operativo_pct: 29.8,
        revenue: 1250000.0,
        total_cost: 393750.0,
        from: "2026-12-01",
        to: "2026-12-22",
      },
      previous_period: {
        food_cost_pct: 33.2,
        food_cost_operativo_pct: 31.4,
        revenue: 980000.0,
        total_cost: 325360.0,
        from: "2026-11-09",
        to: "2026-11-30",
      },
      comparison: { change_pct: -1.7, change_type: "decrease" },
      benchmark: { min_healthy: 28.0, max_healthy: 35.0, status: "good" },
    },
  };
  const env = toAgentJson(contract("analytics food-cost"), value);
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0].current_period.food_cost_pct, 31.5);
  assert.equal(env.data.benchmark.status, "good");
  assert.equal(env.data.comparison.change_type, "decrease");

  const trimmed = toAgentJson(contract("analytics food-cost"), value, "current_period,benchmark");
  assert.deepEqual(trimmed.rows, [{ current_period: value.data.current_period, benchmark: value.data.benchmark }]);
  assert.deepEqual(trimmed.data, { current_period: value.data.current_period, benchmark: value.data.benchmark });
});

test("analytics data-quality: rows come from data.alerts and score metadata is kept", () => {
  const alert = {
    id: "7a1f2c3d-0000-4000-8000-000000000001",
    tenant_id: "7a1f2c3d-0000-4000-8000-0000000000aa",
    purchase_item_id: "7a1f2c3d-0000-4000-8000-000000000002",
    purchase_id: "7a1f2c3d-0000-4000-8000-000000000003",
    purchase_date: "2026-12-10",
    purchase_number: 1042,
    supplier_name: "Lacteos SAS",
    ingredient_id: "7a1f2c3d-0000-4000-8000-000000000004",
    ingredient_name: "Leche",
    alert_type: "price_spike",
    severity: "critical",
    expected_value: 4500.0,
    actual_value: 6200.0,
    deviation_pct: 37.8,
    rolling_avg: 4400.0,
    context: { unit: "L" },
    resolved: false,
    resolved_by: null,
    resolved_at: null,
    resolution_note: null,
    original_value: 6200.0,
    corrected_value: null,
    created_at: "2026-12-11T10:00:00",
  };
  const value = {
    success: true,
    data: {
      score: 88,
      critical: 1,
      warning: 0,
      resolved: 3,
      alerts: [alert],
    },
  };
  const env = toAgentJson(contract("analytics data-quality"), value);
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0].id, alert.id);
  assert.equal(env.rows[0].ingredient_name, "Leche");
  assert.equal(env.data.score, 88);
  assert.equal(env.data.alerts.length, 1);
  assert.equal(env.row_path, "data.alerts");

  const trimmed = toAgentJson(contract("analytics data-quality"), value, "id,severity,ingredient_name");
  assert.deepEqual(trimmed.rows, [
    { id: alert.id, severity: "critical", ingredient_name: "Leche" },
  ]);
  assert.equal(trimmed.data.score, 88);
  assert.equal(trimmed.data.alerts.length, 1);
  assert.equal("resolution_note" in trimmed.data.alerts[0], false);
  assert.equal("resolution_note" in trimmed.rows[0], false);
});

test("analytics rfm: rows come from data.customers and metadata stays in data", () => {
  const customer = {
    customer_id: "7a1f2c3d-0000-4000-8000-000000000010",
    customer_name: "Ana Perez",
    r_score: 5,
    f_score: 4,
    m_score: 5,
    segment: "Champions",
    last_order_date: "2026-12-15T18:30:00",
    order_count: 8,
    total_spent: 240000,
  };
  const value = {
    success: true,
    data: {
      customers: [customer],
      total: 1,
      segments_used: 5,
      evaluated_from: "2026-01-01",
      evaluated_to: "2026-12-22",
    },
  };
  const env = toAgentJson(contract("analytics rfm"), value);
  assert.equal(env.row_path, "data.customers");
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0].segment, "Champions");
  assert.equal(env.data.total, 1);
  assert.equal(env.data.segments_used, 5);

  const trimmed = toAgentJson(contract("analytics rfm"), value, "customer_id,segment,total_spent");
  assert.deepEqual(trimmed.rows, [
    { customer_id: customer.customer_id, segment: "Champions", total_spent: 240000 },
  ]);
  assert.equal(trimmed.data.segments_used, 5);
  assert.equal(trimmed.data.customers.length, 1);
  assert.equal("customer_name" in trimmed.data.customers[0], false);
  assert.equal("customer_name" in trimmed.rows[0], false);
});

test("customers metrics: keeps series and comparison alongside summary", () => {
  const summary = {
    total_customers: 42,
    new_customers: 10,
    returning_customers: 32,
    total_revenue: 4250000.0,
    avg_ticket: 101190.48,
    avg_orders_per_customer: 3.1,
  };
  const topCustomers = [
    { customer_id: "7a1f2c3d-0000-4000-8000-000000000010", name: "Ana Perez", phone: "3001234567", order_count: 8, total_spent: 240000.0 },
  ];
  const withSeries = {
    summary,
    top_customers: topCustomers,
    series: [{ date: "2026-12-01", new_customers: 2, returning_customers: 3, total_customers: 5, revenue: 150000.0 }],
  };
  const seriesEnv = toAgentJson(contract("customers metrics"), withSeries);
  assert.equal(seriesEnv.rows.length, 1);
  assert.equal(seriesEnv.rows[0].name, "Ana Perez");
  assert.deepEqual(seriesEnv.data.summary, summary);
  assert.equal(seriesEnv.data.series.length, 1);
  assert.equal("top_customers" in seriesEnv.data, false);

  const comparison = {
    previous_period: {
      from: "2026-11-01",
      to: "2026-11-30",
      total_customers: 36,
      total_revenue: 3800000.0,
      avg_ticket: 105555.56,
      avg_orders_per_customer: 2.9,
    },
    total_revenue_change_pct: 11.84,
    total_revenue_change_type: "increase",
    total_customers_change_pct: 16.67,
    total_customers_change_type: "increase",
  };
  const withComparison = { summary, top_customers: topCustomers, comparison };
  const compEnv = toAgentJson(contract("customers metrics"), withComparison);
  assert.deepEqual(compEnv.data.summary, summary);
  assert.deepEqual(compEnv.data.comparison, comparison);
  assert.equal("series" in compEnv.data, false);
  assert.equal("top_customers" in compEnv.data, false);
});

test("pagination includes total_count for waros customer-history", () => {
  const value = {
    profile_id: "123e4567-e89b-12d3-a456-426614174000",
    total_count: 42,
    limit: 10,
    offset: 5,
    transactions: [
      {
        id: "t1",
        transaction_type: "earned",
        waros_amount: 25,
        balance_after: 125,
        description: "Compra #1001",
        related_entity_type: "order",
        related_entity_id: "7a1f2c3d-0000-4000-8000-000000000099",
        created_at: "2026-12-01T12:00:00",
      },
    ],
  };
  const env = toAgentJson(contract("waros customer-history"), value);
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0].id, "t1");
  assert.deepEqual(env.pagination, { limit: 10, offset: 5, total_count: 42 });
  assert.deepEqual(env.data, {
    profile_id: "123e4567-e89b-12d3-a456-426614174000",
    total_count: 42,
    limit: 10,
    offset: 5,
  });
});

test("analytics churn-risk: rows come from top-level customers with metadata in data", () => {
  const customer = {
    customer_id: "7a1f2c3d-0000-4000-8000-000000000020",
    name: "Luis Gomez",
    phone: "3109876543",
    last_order_date: "2026-08-01T12:00:00",
    avg_visit_interval_days: 12.5,
    days_since_last_order: 143,
    risk_score: 1.0,
    lifetime_value: 320000,
    waros_balance: 45,
  };
  const value = {
    total_count: 7,
    limit: 20,
    offset: 0,
    threshold_multiplier: 2.0,
    min_orders: 3,
    customers: [customer],
  };
  const env = toAgentJson(contract("analytics churn-risk"), value);
  assert.equal(env.row_path, "customers");
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0].risk_score, 1.0);
  assert.deepEqual(env.data, {
    total_count: 7,
    limit: 20,
    offset: 0,
    threshold_multiplier: 2.0,
    min_orders: 3,
  });

  const trimmed = toAgentJson(contract("analytics churn-risk"), value, "customer_id,name,risk_score");
  assert.deepEqual(trimmed.rows, [{ customer_id: customer.customer_id, name: "Luis Gomez", risk_score: 1.0 }]);
  assert.equal(trimmed.data.total_count, 7);
});

test("analytics cohort: rows come from top-level cohorts", () => {
  const cohort = {
    cohort_label: "2026-W49",
    cohort_date: "2026-11-30",
    cohort_size: 12,
    retention: [
      { period: 1, count: 5, pct: 41.7 },
      { period: 2, count: 3, pct: 25.0 },
    ],
  };
  const value = { period: "weekly", cohorts: [cohort] };
  const env = toAgentJson(contract("analytics cohort"), value);
  assert.equal(env.row_path, "cohorts");
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0].cohort_label, "2026-W49");
  assert.deepEqual(env.data, { period: "weekly" });

  const trimmed = toAgentJson(contract("analytics cohort"), value, "cohort_label,cohort_size");
  assert.deepEqual(trimmed.rows, [{ cohort_label: "2026-W49", cohort_size: 12 }]);
  assert.deepEqual(trimmed.data, { period: "weekly" });
});

test("analytics waros: rows come from top-level groups and summary stays in data", () => {
  const summary = { total_issued: 1500, total_redeemed: 420, redemption_rate_pct: 28.0, active_members: 35 };
  const value = {
    group_by: "day",
    summary,
    groups: [
      { period: "2026-12-20", total_earned: 300, total_redeemed: 120, active_members: 18 },
      { period: "2026-12-21", total_earned: 250, total_redeemed: 80, active_members: 15 },
    ],
  };
  const env = toAgentJson(contract("analytics waros"), value);
  assert.equal(env.row_path, "groups");
  assert.equal(env.rows.length, 2);
  assert.equal(env.rows[0].period, "2026-12-20");
  assert.deepEqual(env.data, { group_by: "day", summary });

  const trimmed = toAgentJson(contract("analytics waros"), value, "period,total_earned");
  assert.deepEqual(trimmed.rows, [
    { period: "2026-12-20", total_earned: 300 },
    { period: "2026-12-21", total_earned: 250 },
  ]);
  assert.deepEqual(trimmed.data, { group_by: "day", summary });
});

test("financial products: rows come from top-level products and analytics metadata stays in data", () => {
  const products = [
    {
      id: "7a1f2c3d-0000-4000-8000-000000000030",
      name: "Brownie",
      category: "Postres",
      margin: 70.0,
      sales: 25,
      cost: 2400,
      profit: 56000,
      tirImpact: 12.5,
      classification: "Star",
      price: 8000.0,
      order_count: 20,
      last_order_date: "2026-12-01T12:00:00",
    },
  ];
  const metrics = {
    best_margin: { percentage: 70.0, product_name: "Brownie" },
    active_products: 1,
    low_performance_count: 0,
    total_revenue: 200000,
    total_profit: 56000,
  };
  const insights = {
    star_products: { count: 1, revenue_percentage: 100, top_product: "Brownie" },
    optimization_needed: { count: 0, lowest_margin_product: null },
    low_performance: { count: 0, potential_tir_improvement: 0 },
  };
  const filters = { period: 365, category: null, min_margin: null, sort_by: "margin" };
  const value = {
    categories: ["Postres"],
    metrics,
    products,
    insights,
    filters,
  };
  const env = toAgentJson(contract("financial products"), value);
  assert.equal(env.row_path, "products");
  assert.equal(env.rows.length, 1);
  assert.equal(env.rows[0].name, "Brownie");
  assert.deepEqual(env.data, { categories: ["Postres"], metrics, insights, filters });

  const trimmed = toAgentJson(contract("financial products"), value, "name,margin,sales");
  assert.deepEqual(trimmed.rows, [{ name: "Brownie", margin: 70.0, sales: 25 }]);
  assert.deepEqual(trimmed.data, { categories: ["Postres"], metrics, insights, filters });
});

test("suppliers list strips access_token recursively and masks phones in rows and data", () => {
  const supplier = {
    id: "s1",
    name: "Proveedor",
    phone: "3001234567",
    access_token: "secret-token",
    contact_info: { phone: "6015551234", access_token: "nested-token", email: "p@example.com" },
  };
  const value = {
    success: true,
    data: [supplier, { id: "s2", name: "Sin telefono", phone: "", access_token: "secret-2" }],
    total: 2,
    page: 1,
    limit: 50,
    stats: {},
    metadata: {},
  };

  const env = toAgentJson(contract("suppliers list"), value);
  const text = JSON.stringify(env);
  assert.equal(text.includes("access_token"), false);
  assert.equal(text.includes("secret-token"), false);
  assert.equal(text.includes("nested-token"), false);
  assert.equal(text.includes("3001234567"), false);
  assert.equal(text.includes("6015551234"), false);
  assert.equal(env.rows[0].phone, "***4567");
  assert.equal(env.rows[0].contact_info.phone, "***1234");
  assert.equal(env.rows[1].phone, "");
  assert.equal(env.rows[0].contact_info.email, "p@example.com");
  assert.deepEqual(env.pagination, { limit: 50, total: 2 });

  const objectContract = { ...contract("suppliers list"), shape: "data_object" };
  const dataEnv = toAgentJson(objectContract, { success: true, data: { supplier } });
  const dataText = JSON.stringify(dataEnv);
  assert.equal(dataText.includes("access_token"), false);
  assert.equal(dataText.includes("secret-token"), false);
  assert.equal(dataText.includes("nested-token"), false);
  assert.equal(dataText.includes("3001234567"), false);
  assert.equal(dataEnv.data.supplier.phone, "***4567");
  assert.equal(dataEnv.data.supplier.contact_info.phone, "***1234");

  const filtered = toAgentJson(contract("suppliers list"), value, "name,phone");
  assert.deepEqual(filtered.rows[0], { name: "Proveedor", phone: "***4567" });
  assert.equal(JSON.stringify(filtered).includes("access_token"), false);
  assert.equal(JSON.stringify(filtered).includes("3001234567"), false);
});

test("customers phones stay unchanged by default and mask with include_contact=false", () => {
  const value = {
    data: [
      { customer_id: "c1", name: "Ana", phone: "3001234567", order_count: 2, total_spent: 1000 },
    ],
    total: 1,
    limit: 50,
    offset: 0,
  };
  const legacy = toAgentJson(contract("customers list"), value);
  assert.equal(legacy.rows[0].phone, "3001234567");
  assert.equal(legacy.data, null);

  const masked = toAgentJson(contract("customers list"), value, undefined, { includeContact: false });
  assert.equal(masked.rows[0].phone, "***4567");
  assert.equal(JSON.stringify(masked).includes("3001234567"), false);

  const filtered = toAgentJson(contract("customers list"), value, "name,phone");
  assert.equal(filtered.rows[0].phone, "3001234567");
  const filteredMasked = toAgentJson(contract("customers list"), value, "name,phone", { includeContact: false });
  assert.deepEqual(filteredMasked.rows[0], { name: "Ana", phone: "***4567" });
});

test("batch 2 contracts expose rows, data and pagination for real shapes", () => {
  const stock = toAgentJson(
    contract("inventory stock"),
    {
      success: true,
      data: [{ id: "i1", ingredient_name: "Papa", current_stock: 10, status: "low", secret: "leak" }],
      total: 1,
      limit: 250,
      offset: 0,
      stats: { critical_count: 1 },
      metadata: {},
    },
    "id,ingredient_name,current_stock",
  );
  assert.equal(stock.paginates, true);
  assert.deepEqual(stock.rows, [{ id: "i1", ingredient_name: "Papa", current_stock: 10 }]);
  assert.deepEqual(stock.pagination, { limit: 250, offset: 0, total: 1 });
  assert.equal(JSON.stringify(stock).includes("secret"), false);

  const menu = toAgentJson(
    contract("menu public"),
    {
      success: true,
      data: {
        restaurant_name: "Armelo",
        categories: [{ id: "c1", name: "Burgers", secret: "x" }],
        products: [{ id: "p1", name: "Papas" }],
      },
    },
    "restaurant_name,products",
  );
  assert.equal(menu.rows.length, 1);
  assert.equal(menu.data.restaurant_name, "Armelo");
  assert.equal("categories" in menu.data, false);
  assert.equal(JSON.stringify(menu).includes("secret"), false);

  const product = toAgentJson(
    contract("product detail"),
    {
      success: true,
      data: {
        id: "p1",
        name: "Papas",
        price: 5000,
        modifier_groups: [],
        is_available_online: true,
        secret: "leak",
      },
    },
    "id,name,price,is_available_online",
  );
  assert.deepEqual(product.rows, [{ id: "p1", name: "Papas", price: 5000, is_available_online: true }]);
  assert.deepEqual(product.data, { id: "p1", name: "Papas", price: 5000, is_available_online: true });
  assert.equal(JSON.stringify(product).includes("secret"), false);
});

test("error envelope keeps waro.agent.v1 shape", () => {
  const err = toAgentError("sales list", "unknown field 'x'", errorKind("unknown field 'x'"));
  assert.equal(err.ok, false);
  assert.equal(err.schema_version, "waro.agent.v1");
  assert.equal(err.error.kind, "validation");
});
