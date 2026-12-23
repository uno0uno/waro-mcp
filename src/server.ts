import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CONTRACTS, contractFor, type CommandContract } from "./contracts.js";
import { validateDate, validateEnum, validateFields, validateUuid } from "./validate.js";
import { loadConfig, type WaroConfig } from "./config.js";
import { WaroClient } from "./client.js";
import { toAgentJson, toAgentError, errorKind } from "./output.js";

function requireContract(command: string): CommandContract {
  const contract = contractFor(command);
  if (!contract) throw new Error(`Unknown command contract: ${command}`);
  return contract;
}

interface CallOptions {
  path?: string;
  query?: Record<string, string | undefined>;
  includeContact?: boolean;
}

function withQuery(path: string, query?: Record<string, string | undefined>): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, value);
  }
  const qs = params.toString();
  if (!qs) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${qs}`;
}

export function createWaroServer(getConfig?: () => WaroConfig): McpServer {
  const server = new McpServer({ name: "waro-mcp", version: "0.1.0" });

  function getClient(): WaroClient {
    const cfg = getConfig ? getConfig() : loadConfig();
    return new WaroClient(cfg);
  }

  async function callWithAgent(contract: CommandContract, body: unknown, fields?: string, options: CallOptions = {}) {
    try {
      validateFields(contract.fields, fields);
      const client = getClient();
      const requestPath = withQuery(options.path ?? contract.path, options.query);
      const data = contract.method === "GET" ? await client.get(requestPath) : await client.post(requestPath, body as Record<string, unknown>);
      const envelope = toAgentJson(contract, data, fields, { includeContact: options.includeContact });
      return { content: [{ type: "text" as const, text: JSON.stringify(envelope, null, 2) }] };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const err = toAgentError(contract.command, msg, errorKind(msg));
      return { content: [{ type: "text" as const, text: JSON.stringify(err, null, 2) }], isError: true as const };
    }
  }

  function fieldsValidationError(contract: CommandContract, fields?: string) {
    try {
      validateFields(contract.fields, fields);
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const err = toAgentError(contract.command, msg, "validation");
      return { content: [{ type: "text" as const, text: JSON.stringify(err, null, 2) }], isError: true as const };
    }
  }

  function compareCustomError(contract: CommandContract, a: { compare_to?: string; compare_from?: string; compare_date_to?: string }) {
    if (a.compare_to !== "custom") return null;
    if (!a.compare_from || !a.compare_date_to) {
      const err = toAgentError(contract.command, "compare_to='custom' requires compare_from and compare_date_to", "validation");
      return { content: [{ type: "text" as const, text: JSON.stringify(err, null, 2) }], isError: true as const };
    }
    return null;
  }

  server.registerTool("waro_ping", { description: "Health check — returns ok.", inputSchema: z.object({}) }, async () => ({
    content: [{ type: "text" as const, text: JSON.stringify({ ok: true, message: "waro-mcp alive — 35 tools available" }) }],
  }));

  const salesList = requireContract("sales list");
  server.registerTool("sales_list", { description: salesList.description, inputSchema: z.object({ limit: z.number().min(1).max(250).default(50).describe("Max results 1-250"), offset: z.number().min(0).default(0), payment_method: z.enum(["cash","card","digital"]).optional(), status: z.enum(["completed","cancelled","pending"]).optional(), date_from: z.string().optional().describe("YYYY-MM-DD"), date_to: z.string().optional(), timezone: z.string().default("America/Bogota"), sort_field: z.enum(["order_date","order_number","total_amount","customer_name","payment_method"]).default("order_date"), sort_direction: z.enum(["asc","desc"]).default("desc"), fields: z.string().optional().describe("Comma-separated response fields"), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    if (a.status) validateEnum("status", a.status, ["completed","cancelled","pending"]);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(salesList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(salesList, { limit: a.limit, offset: a.offset, paymentMethod: a.payment_method, status: a.status, dateFrom: a.date_from, dateTo: a.date_to, timezone: a.timezone, sortField: a.sort_field, sortDirection: a.sort_direction }, a.fields);
  });

  const salesMetrics = requireContract("sales metrics");
  server.registerTool("sales_metrics", { description: salesMetrics.description, inputSchema: z.object({ date_from: z.string().optional().describe("YYYY-MM-DD"), date_to: z.string().optional(), group_by: z.enum(["date","weekday","hour","product","payment","ticket"]).optional(), timezone: z.string().default("America/Bogota"), limit: z.number().min(1).max(100).default(20), sort_by: z.enum(["quantity","revenue"]).default("quantity"), ranges: z.array(z.number()).min(2).optional().describe("Custom ticket price ranges (min 2 values); only valid with group_by='ticket' (e.g. [0,15000,25000,40000,60000,100000,999999999])"), compare_to: z.string().optional(), compare_from: z.string().optional().describe("YYYY-MM-DD (required when compare_to=custom)"), compare_date_to: z.string().optional().describe("YYYY-MM-DD (required when compare_to=custom)"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    if (a.compare_from) validateDate("compare-from", a.compare_from); if (a.compare_date_to) validateDate("compare-date-to", a.compare_date_to);
    if (a.ranges && a.group_by !== "ticket") {
      const err = toAgentError(salesMetrics.command, "ranges is only valid when group_by='ticket'", "validation");
      return { content: [{ type: "text" as const, text: JSON.stringify(err, null, 2) }], isError: true as const };
    }
    const customError = compareCustomError(salesMetrics, a);
    if (customError) return customError;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(salesMetrics, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(salesMetrics, { dateFrom: a.date_from, dateTo: a.date_to, groupBy: a.group_by, timezone: a.timezone, limit: a.limit, sortBy: a.sort_by, ranges: a.ranges, compareTo: a.compare_to, compareFrom: a.compare_from, compareDateTo: a.compare_date_to }, a.fields);
  });

  const salesDetail = requireContract("sales detail");
  server.registerTool("sales_detail", { description: salesDetail.description, inputSchema: z.object({ order_id: z.string().describe("Order UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    validateUuid("order-id", a.order_id);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(salesDetail, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(salesDetail, { orderId: a.order_id }, a.fields);
  });

  const customersList = requireContract("customers list");
  server.registerTool("customers_list", { description: customersList.description, inputSchema: z.object({ limit: z.number().min(1).max(250).default(50), offset: z.number().min(0).default(0), search: z.string().optional().describe("Partial name or phone search"), date_from: z.string().optional().describe("YYYY-MM-DD"), date_to: z.string().optional(), timezone: z.string().default("America/Bogota"), sort_field: z.enum(["total_spent","order_count","last_order_date","avg_ticket"]).default("total_spent"), sort_direction: z.enum(["asc","desc"]).default("desc"), include_contact: z.boolean().optional().describe("Set false to mask customer phones; omit for legacy output"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(customersList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(customersList, { limit: a.limit, offset: a.offset, search: a.search, dateFrom: a.date_from, dateTo: a.date_to, timezone: a.timezone, sortField: a.sort_field, sortDirection: a.sort_direction }, a.fields, { includeContact: a.include_contact });
  });

  const customersDetail = requireContract("customers detail");
  server.registerTool("customers_detail", { description: customersDetail.description, inputSchema: z.object({ customer_id: z.string().describe("Customer UUID"), include_contact: z.boolean().optional().describe("Set false to mask customer phones; omit for legacy output"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    validateUuid("customer-id", a.customer_id);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(customersDetail, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true }, null, 2) }] };
    }
    return callWithAgent(customersDetail, { customerId: a.customer_id }, a.fields, { includeContact: a.include_contact });
  });

  const customersOrders = requireContract("customers orders");
  server.registerTool("customers_orders", { description: customersOrders.description, inputSchema: z.object({ customer_id: z.string(), limit: z.number().min(1).max(100).default(50).describe("Max results 1-100"), offset: z.number().min(0).default(0), date_from: z.string().optional(), date_to: z.string().optional(), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => callWithAgent(customersOrders, { customerId: a.customer_id, limit: a.limit, offset: a.offset, dateFrom: a.date_from, dateTo: a.date_to }, a.fields));

  const customersMetrics = requireContract("customers metrics");
  server.registerTool("customers_metrics", { description: customersMetrics.description, inputSchema: z.object({ date_from: z.string().optional().describe("YYYY-MM-DD"), date_to: z.string().optional(), group_by: z.enum(["date","weekday","month"]).optional(), compare_to: z.string().optional(), compare_from: z.string().optional().describe("YYYY-MM-DD (required when compare_to=custom)"), compare_date_to: z.string().optional().describe("YYYY-MM-DD (required when compare_to=custom)"), timezone: z.string().default("America/Bogota"), include_contact: z.boolean().optional().describe("Set false to mask customer phones; omit for legacy output"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    if (a.compare_from) validateDate("compare-from", a.compare_from); if (a.compare_date_to) validateDate("compare-date-to", a.compare_date_to);
    if (a.group_by) validateEnum("group-by", a.group_by, ["date","weekday","month"]);
    const customError = compareCustomError(customersMetrics, a);
    if (customError) return customError;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(customersMetrics, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(customersMetrics, { dateFrom: a.date_from, dateTo: a.date_to, groupBy: a.group_by, compareTo: a.compare_to, compareFrom: a.compare_from, compareDateTo: a.compare_date_to, timezone: a.timezone }, a.fields, { includeContact: a.include_contact });
  });

  const menuProducts = requireContract("menu products");
  server.registerTool("menu_products", { description: menuProducts.description, inputSchema: z.object({ limit: z.number().min(1).max(250).default(50), offset: z.number().min(0).default(0), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => callWithAgent(menuProducts, { limit: a.limit, offset: a.offset }, a.fields));

  const menuRecipes = requireContract("menu recipes");
  server.registerTool("menu_recipes", { description: menuRecipes.description, inputSchema: z.object({ limit: z.number().min(1).max(250).default(50), offset: z.number().min(0).default(0), fields: z.string().optional() }) }, async (a) => callWithAgent(menuRecipes, { limit: a.limit, offset: a.offset }, a.fields));

  const menuModifiers = requireContract("menu modifiers");
  server.registerTool("menu_modifiers", { description: menuModifiers.description, inputSchema: z.object({ limit: z.number().min(1).max(250).default(50), offset: z.number().min(0).default(0), fields: z.string().optional() }) }, async (a) => callWithAgent(menuModifiers, { limit: a.limit, offset: a.offset }, a.fields));

  const analyticsMenu = requireContract("analytics menu");
  server.registerTool("analytics_menu", { description: analyticsMenu.description, inputSchema: z.object({ date_from: z.string().optional(), date_to: z.string().optional(), limit: z.number().int().min(1).max(100).default(10), fields: z.string().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    return callWithAgent(analyticsMenu, { dateFrom: a.date_from, dateTo: a.date_to, limit: a.limit }, a.fields);
  });

  const analyticsFoodCost = requireContract("analytics food-cost");
  server.registerTool("analytics_food_cost", { description: analyticsFoodCost.description, inputSchema: z.object({ date_from: z.string().optional(), date_to: z.string().optional(), compare_to: z.string().optional(), compare_from: z.string().optional().describe("YYYY-MM-DD (required when compare_to=custom)"), compare_date_to: z.string().optional().describe("YYYY-MM-DD (required when compare_to=custom)"), fields: z.string().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    if (a.compare_from) validateDate("compare-from", a.compare_from); if (a.compare_date_to) validateDate("compare-date-to", a.compare_date_to);
    const customError = compareCustomError(analyticsFoodCost, a);
    if (customError) return customError;
    return callWithAgent(analyticsFoodCost, { dateFrom: a.date_from, dateTo: a.date_to, compareTo: a.compare_to, compareFrom: a.compare_from, compareDateTo: a.compare_date_to }, a.fields);
  });

  const analyticsAlerts = requireContract("analytics alerts");
  server.registerTool("analytics_alerts", { description: analyticsAlerts.description, inputSchema: z.object({ fields: z.string().optional() }) }, async (a) => callWithAgent(analyticsAlerts, {}, a.fields));

  const analyticsDataQuality = requireContract("analytics data-quality");
  server.registerTool("analytics_data_quality", { description: analyticsDataQuality.description, inputSchema: z.object({ fields: z.string().optional() }) }, async (a) => callWithAgent(analyticsDataQuality, {}, a.fields));

  const analyticsCohort = requireContract("analytics cohort");
  server.registerTool("analytics_cohort", { description: analyticsCohort.description, inputSchema: z.object({ date_from: z.string().optional(), date_to: z.string().optional(), period: z.enum(["weekly","monthly"]).optional(), periods: z.number().int().min(1).max(24).default(8), timezone: z.string().default("America/Bogota"), fields: z.string().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    return callWithAgent(analyticsCohort, { dateFrom: a.date_from, dateTo: a.date_to, period: a.period, periods: a.periods, timezone: a.timezone }, a.fields);
  });

  const analyticsWaros = requireContract("analytics waros");
  server.registerTool("analytics_waros", { description: analyticsWaros.description, inputSchema: z.object({ date_from: z.string().optional(), date_to: z.string().optional(), group_by: z.enum(["day","week","customer"]).optional(), include_contact: z.boolean().optional().describe("Set false to mask customer phones; omit for legacy output") }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    return callWithAgent(analyticsWaros, { dateFrom: a.date_from, dateTo: a.date_to, groupBy: a.group_by }, undefined, { includeContact: a.include_contact });
  });

  const analyticsRfm = requireContract("analytics rfm");
  server.registerTool("analytics_rfm", { description: analyticsRfm.description, inputSchema: z.object({ date_from: z.string().optional(), date_to: z.string().optional(), segments: z.number().int().min(2).max(10).default(5), timezone: z.string().default("America/Bogota"), fields: z.string().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    return callWithAgent(analyticsRfm, { dateFrom: a.date_from, dateTo: a.date_to, segments: a.segments, timezone: a.timezone }, a.fields);
  });

  const analyticsChurnRisk = requireContract("analytics churn-risk");
  server.registerTool("analytics_churn_risk", { description: analyticsChurnRisk.description, inputSchema: z.object({ threshold_multiplier: z.number().min(1).default(2), min_orders: z.number().int().min(2).default(3), limit: z.number().int().min(1).max(100).default(20), offset: z.number().int().min(0).default(0), include_contact: z.boolean().optional().describe("Set false to mask customer phones; omit for legacy output"), fields: z.string().optional() }) }, async (a) => callWithAgent(analyticsChurnRisk, { threshold_multiplier: a.threshold_multiplier, min_orders: a.min_orders, limit: a.limit, offset: a.offset }, a.fields, { includeContact: a.include_contact }));

  const financialProducts = requireContract("financial products");
  server.registerTool("financial_products", { description: financialProducts.description, inputSchema: z.object({ date_from: z.string().optional(), date_to: z.string().optional(), period: z.number().int().min(1).max(730).default(365), category: z.string().optional(), min_margin: z.number().int().optional(), sort_by: z.enum(["margin","revenue","cost","quantity"]).default("margin"), fields: z.string().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    return callWithAgent(financialProducts, { dateFrom: a.date_from, dateTo: a.date_to, period: a.period, category: a.category, minMargin: a.min_margin, sortBy: a.sort_by }, a.fields);
  });

  const warosEstimate = requireContract("waros estimate");
  server.registerTool("waros_estimate", { description: warosEstimate.description, inputSchema: z.object({ total: z.number().describe("Purchase total"), customer_id: z.string().optional() }) }, async (a) => callWithAgent(warosEstimate, { totalAmount: a.total, customerId: a.customer_id }));

  const warosBalances = requireContract("waros balances");
  server.registerTool("waros_balances", { description: warosBalances.description, inputSchema: z.object({ profile_ids: z.array(z.string()).describe("Profile IDs"), fields: z.string().optional() }) }, async (a) => callWithAgent(warosBalances, { profileIds: a.profile_ids }, a.fields));

  const warosCustomerSummary = requireContract("waros customer-summary");
  server.registerTool("waros_customer_summary", { description: warosCustomerSummary.description, inputSchema: z.object({ profile_id: z.string().describe("Customer profile UUID"), fields: z.string().optional() }) }, async (a) => {
    validateUuid("profile-id", a.profile_id);
    return callWithAgent(warosCustomerSummary, { profileId: a.profile_id }, a.fields);
  });

  const warosCustomerHistory = requireContract("waros customer-history");
  server.registerTool("waros_customer_history", { description: warosCustomerHistory.description, inputSchema: z.object({ profile_id: z.string().describe("Customer profile UUID"), limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0), transaction_type: z.enum(["earned","manual"]).optional().describe("Filter by transaction type"), fields: z.string().optional() }) }, async (a) => {
    validateUuid("profile-id", a.profile_id);
    if (a.transaction_type) validateEnum("transaction-type", a.transaction_type, ["earned","manual"]);
    return callWithAgent(warosCustomerHistory, { profileId: a.profile_id, limit: a.limit, offset: a.offset, transactionType: a.transaction_type }, a.fields);
  });

  const queriesSchema = requireContract("queries schema");
  server.registerTool("queries_schema", { description: queriesSchema.description, inputSchema: z.object({ fields: z.string().optional() }) }, async (a) => callWithAgent(queriesSchema, {}, a.fields));

  const queriesRun = requireContract("queries run");
  server.registerTool("queries_run", { description: queriesRun.description, inputSchema: z.object({ spec: z.string().describe("JSON QuerySpec string"), fields: z.string().optional() }) }, async (a) => { const spec = JSON.parse(a.spec); return callWithAgent(queriesRun, spec, a.fields); });

  const inventoryStock = requireContract("inventory stock");
  server.registerTool("inventory_stock", { description: inventoryStock.description, inputSchema: z.object({ limit: z.number().int().min(1).max(500).default(250).describe("Items per page 1-500"), offset: z.number().int().min(0).default(0), search: z.string().optional().describe("Search by ingredient name"), status_filter: z.enum(["all","low","negative","ok"]).default("all").describe("Filter by status"), category: z.string().optional(), unit: z.string().optional(), sort_field: z.string().default("current_stock").describe("Sort field"), sort_direction: z.enum(["asc","desc"]).default("desc"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    validateEnum("status-filter", a.status_filter, ["all","low","negative","ok"]);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(inventoryStock, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(inventoryStock, { limit: a.limit, offset: a.offset, search: a.search, statusFilter: a.status_filter, category: a.category, unit: a.unit, sortField: a.sort_field, sortDirection: a.sort_direction }, a.fields);
  });

  const inventoryMovements = requireContract("inventory movements");
  server.registerTool("inventory_movements", { description: inventoryMovements.description, inputSchema: z.object({ limit: z.number().int().min(1).max(500).default(100).describe("Items per page 1-500"), offset: z.number().int().min(0).default(0), ingredient_id: z.string().optional().describe("Ingredient UUID"), movement_type: z.string().optional().describe("Filter by movement type"), quantity_direction: z.enum(["positive","negative"]).optional(), start_date: z.string().optional().describe("YYYY-MM-DD"), end_date: z.string().optional().describe("YYYY-MM-DD"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.ingredient_id) validateUuid("ingredient-id", a.ingredient_id);
    if (a.start_date) validateDate("start-date", a.start_date); if (a.end_date) validateDate("end-date", a.end_date);
    if (a.quantity_direction) validateEnum("quantity-direction", a.quantity_direction, ["positive","negative"]);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(inventoryMovements, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(inventoryMovements, { limit: a.limit, offset: a.offset, ingredientId: a.ingredient_id, movementType: a.movement_type, quantityDirection: a.quantity_direction, startDate: a.start_date, endDate: a.end_date }, a.fields);
  });

  const purchasesDirect = requireContract("purchases direct");
  server.registerTool("purchases_direct", { description: purchasesDirect.description, inputSchema: z.object({ page: z.number().int().min(1).default(1), limit: z.number().int().min(1).max(250).default(50), search: z.string().optional().describe("Search by purchase, invoice, or supplier"), status: z.string().optional(), supplier_id: z.string().optional().describe("Supplier UUID"), date_filter: z.enum(["today","yesterday","last_week","15_days","1_month","3_months"]).optional(), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.supplier_id) validateUuid("supplier-id", a.supplier_id);
    if (a.date_filter) validateEnum("date-filter", a.date_filter, ["today","yesterday","last_week","15_days","1_month","3_months"]);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(purchasesDirect, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(purchasesDirect, { page: a.page, limit: a.limit, search: a.search, status: a.status, supplierId: a.supplier_id, dateFilter: a.date_filter }, a.fields);
  });

  const suppliersList = requireContract("suppliers list");
  server.registerTool("suppliers_list", { description: suppliersList.description, inputSchema: z.object({ page: z.number().int().min(1).default(1), limit: z.number().int().min(1).max(250).default(50), search: z.string().optional().describe("Search by supplier fields"), search_field: z.enum(["name","tax_id","email","phone"]).optional(), is_active: z.boolean().optional(), payment_terms: z.string().optional(), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.search_field) validateEnum("search-field", a.search_field, ["name","tax_id","email","phone"]);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(suppliersList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(suppliersList, { page: a.page, limit: a.limit, search: a.search, searchField: a.search_field, isActive: a.is_active, paymentTerms: a.payment_terms }, a.fields);
  });

  const restaurantProfile = requireContract("restaurant profile");
  server.registerTool("restaurant_profile", { description: restaurantProfile.description, inputSchema: z.object({ fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(restaurantProfile, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path: restaurantProfile.path }, null, 2) }] };
    }
    return callWithAgent(restaurantProfile, {}, a.fields);
  });

  const menuPublic = requireContract("menu public");
  server.registerTool("menu_public", { description: menuPublic.description, inputSchema: z.object({ category_id: z.string().optional().describe("Category UUID to filter menu products"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.category_id) validateUuid("category-id", a.category_id);
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuPublic, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path: withQuery(menuPublic.path, { category_id: a.category_id }) }, null, 2) }] };
    }
    return callWithAgent(menuPublic, {}, a.fields, { query: a.category_id ? { category_id: a.category_id } : undefined });
  });

  const productDetail = requireContract("product detail");
  server.registerTool("product_detail", { description: productDetail.description, inputSchema: z.object({ product_id: z.string().describe("Product UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    validateUuid("product-id", a.product_id);
    const path = `/v1/product/${a.product_id}`;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(productDetail, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path }, null, 2) }] };
    }
    return callWithAgent(productDetail, {}, a.fields, { path });
  });

  const metricsOverview = requireContract("agent metrics overview");
  server.registerTool("metrics_overview", { description: metricsOverview.description, inputSchema: z.object({ date_from: z.string().optional().describe("YYYY-MM-DD"), date_to: z.string().optional(), compare_from: z.string().optional().describe("YYYY-MM-DD (requires compare_to)"), compare_to: z.string().optional(), timezone: z.string().default("America/Bogota"), fields: z.string().optional(), dry_run: z.boolean().optional() }) }, async (a) => {
    if (a.date_from) validateDate("date-from", a.date_from); if (a.date_to) validateDate("date-to", a.date_to);
    if (a.compare_from) validateDate("compare-from", a.compare_from); if (a.compare_to) validateDate("compare-to", a.compare_to);
    if ((a.compare_from && !a.compare_to) || (a.compare_to && !a.compare_from)) {
      const err = toAgentError(metricsOverview.command, "compare_from and compare_to must be sent together", "validation");
      return { content: [{ type: "text" as const, text: JSON.stringify(err, null, 2) }], isError: true as const };
    }
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(metricsOverview, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, body: a }, null, 2) }] };
    }
    return callWithAgent(metricsOverview, { dateFrom: a.date_from, dateTo: a.date_to, compareFrom: a.compare_from, compareTo: a.compare_to, timezone: a.timezone }, a.fields);
  });

  server.registerTool("waro_schema", { description: "Introspect Waro API contracts — list all tools/contracts or detail one.", inputSchema: z.object({ command: z.string().optional().describe("e.g. sales list") }) }, async (a) => {
    if (a.command) { const c = contractFor(a.command); if (!c) throw new Error(`unknown command ${a.command}`); return { content: [{ type: "text" as const, text: JSON.stringify(c, null, 2) }] }; }
    return { content: [{ type: "text" as const, text: JSON.stringify(CONTRACTS.map((c) => ({ command: c.command, path: c.path, scope: c.scope, description: c.description })), null, 2) }] };
  });

  return server;
}
