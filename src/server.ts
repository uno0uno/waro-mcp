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

const READ_ONLY_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false };
const WRITE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false };
const DESTRUCTIVE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true };

const productIngredientSchema = z.object({
  ingredient_id: z.string(),
  quantity: z.number(),
  unit: z.string(),
});

const productRecipeBaseSchema = z.object({
  recipe_base_id: z.string(),
  quantity: z.number().optional(),
});

const modifierSchema = z.object({
  name: z.string(),
  price: z.number().optional(),
  max_limit: z.number().int().min(1).optional(),
  included_quantity: z.number().int().min(0).optional(),
  is_default: z.boolean().optional(),
  is_available: z.boolean().optional(),
  sort_order: z.number().int().min(0).optional(),
  option_type: z.enum(["INGREDIENT", "RECIPE", "PRODUCT", "NONE"]).optional(),
  ingredient_id: z.string().optional(),
  ingredient_quantity: z.number().optional(),
  ingredient_unit: z.string().optional(),
  recipe_base_type_id: z.string().optional(),
  recipe_base_quantity: z.number().optional(),
  recipe_lines: z.array(z.object({ ingredient_id: z.string(), quantity: z.number(), unit: z.string() })).optional(),
  linked_product_id: z.string().optional(),
  linked_product_quantity: z.number().optional(),
});

const recipeBaseIngredientSchema = z.object({
  ingredient_id: z.string(),
  base_quantity: z.number(),
  unit: z.string(),
  is_required: z.boolean().optional(),
  notes: z.string().optional(),
});

const PRODUCT_UPDATE_KEYS = [
  "name","description","price","es_cortesia","category_id","product_base_type_id","recipe_base_ids","recipe_bases","ingredients",
  "preparation_time","controla_stock","is_available","is_available_online","is_available_table_qr","is_combo","is_resale","open_priced",
  "allow_modifiers","tax_category","tax_resolution","tax_line_key","station_id","kitchen_name","image_url","costo_percibido",
];

const PRODUCT_WRITE_KEYS = [
  ...PRODUCT_UPDATE_KEYS,
  "auto_resale_ingredient","resale_unit_weight_gr","resale_unit_weight_unit","resale_ingredient_type","resale_ingredient_category",
  "auto_simple_ingredient","simple_unit","simple_unit_weight_gr","simple_unit_weight_unit","simple_ingredient_type",
  "simple_ingredient_category","simple_purchase_units",
];

const productBaseInputShape = {
  name: z.string().optional().describe("Product name (required on create)"),
  description: z.string().nullable().optional(),
  price: z.number().min(0).optional().describe("Sale price (required on create; 0 only with es_cortesia=true)"),
  es_cortesia: z.boolean().optional(),
  category_id: z.string().optional().describe("Category UUID (required on create)"),
  product_base_type_id: z.string().optional(),
  recipe_base_ids: z.array(z.string()).optional().describe("Deprecated: recipe base IDs (quantity=1 each)"),
  recipe_bases: z.array(productRecipeBaseSchema).optional().describe("Recipe bases with per-product multiplier"),
  ingredients: z.array(productIngredientSchema).optional().describe("Recipe ingredients; empty list = no inventory tracking"),
  preparation_time: z.number().int().min(0).optional(),
  controla_stock: z.boolean().optional().describe("Deprecated: ignored, always true"),
  is_available: z.boolean().optional(),
  is_available_online: z.boolean().optional(),
  is_available_table_qr: z.boolean().optional(),
  is_combo: z.boolean().optional(),
  is_resale: z.boolean().optional(),
  open_priced: z.boolean().optional(),
  allow_modifiers: z.boolean().optional(),
  tax_category: z.enum(["standard", "liquor", "exempt"]).optional(),
  tax_resolution: z.enum(["inherit", "exempt", "line"]).optional(),
  tax_line_key: z.string().nullable().optional(),
  station_id: z.string().optional(),
  kitchen_name: z.string().nullable().optional(),
  image_url: z.string().nullable().optional(),
  costo_percibido: z.number().min(0).nullable().optional(),
};

const productCreateOnlyShape = {
  auto_resale_ingredient: z.boolean().optional(),
  resale_unit_weight_gr: z.number().optional(),
  resale_unit_weight_unit: z.enum(["gr", "ml"]).optional(),
  resale_ingredient_type: z.enum(["food", "supply"]).optional(),
  resale_ingredient_category: z.string().nullable().optional(),
  auto_simple_ingredient: z.boolean().optional(),
  simple_unit: z.string().optional(),
  simple_unit_weight_gr: z.number().optional(),
  simple_unit_weight_unit: z.enum(["gr", "ml"]).optional(),
  simple_ingredient_type: z.enum(["food", "supply", "service"]).optional(),
  simple_ingredient_category: z.string().nullable().optional(),
  simple_purchase_units: z.array(z.record(z.any())).optional(),
};

function pickDefined(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of keys) {
    if (args[key] !== undefined) body[key] = args[key];
  }
  return body;
}

function queryParams(values: Record<string, string | number | boolean | undefined>): Record<string, string | undefined> {
  const query: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) query[key] = String(value);
  }
  return query;
}

function errorResult(contract: CommandContract, message: string, kind: string) {
  const err = toAgentError(contract.command, message, kind);
  return { content: [{ type: "text" as const, text: JSON.stringify(err, null, 2) }], isError: true as const };
}

function dryRunResult(method: string, path: string, body: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method, path, body }, null, 2) }] };
}

function validationFailure(contract: CommandContract, fn: () => void) {
  try {
    fn();
    return null;
  } catch (e) {
    return errorResult(contract, e instanceof Error ? e.message : String(e), "validation");
  }
}

function requireNonEmpty(contract: CommandContract, field: string, value: unknown) {
  if (typeof value !== "string" || value.trim() === "") {
    return errorResult(contract, `${field} is required and must be a non-empty string`, "validation");
  }
  return null;
}

function validateUuidArg(contract: CommandContract, name: string, value: unknown) {
  if (typeof value !== "string") return errorResult(contract, `invalid value for --${name}: expected UUID format`, "validation");
  return validationFailure(contract, () => validateUuid(name, value));
}

function validateUuidList(contract: CommandContract, name: string, values: unknown) {
  if (!Array.isArray(values)) return null;
  for (const value of values) {
    const err = validateUuidArg(contract, name, value);
    if (err) return err;
  }
  return null;
}

function productRefsError(contract: CommandContract, a: Record<string, unknown>) {
  for (const [name, value] of [["product-base-type-id", a.product_base_type_id], ["station-id", a.station_id]] as Array<[string, unknown]>) {
    if (value === undefined || value === null) continue;
    const err = validateUuidArg(contract, name, value);
    if (err) return err;
  }
  const recipeBasesError = validateUuidList(contract, "recipe-base-id", a.recipe_base_ids);
  if (recipeBasesError) return recipeBasesError;
  if (Array.isArray(a.recipe_bases)) {
    for (const rb of a.recipe_bases) {
      const err = validateUuidArg(contract, "recipe-base-id", (rb as Record<string, unknown>)?.recipe_base_id);
      if (err) return err;
    }
  }
  if (Array.isArray(a.ingredients)) {
    for (const ing of a.ingredients) {
      const err = validateUuidArg(contract, "ingredient-id", (ing as Record<string, unknown>)?.ingredient_id);
      if (err) return err;
    }
  }
  return null;
}

function modifierRefsError(contract: CommandContract, modifiers: unknown) {
  if (!Array.isArray(modifiers)) return null;
  for (const m of modifiers) {
    const mod = (m ?? {}) as Record<string, unknown>;
    for (const [name, value] of [["ingredient-id", mod.ingredient_id], ["recipe-base-type-id", mod.recipe_base_type_id], ["linked-product-id", mod.linked_product_id]] as Array<[string, unknown]>) {
      if (value === undefined || value === null) continue;
      const err = validateUuidArg(contract, name, value);
      if (err) return err;
    }
    if (Array.isArray(mod.recipe_lines)) {
      for (const line of mod.recipe_lines) {
        const err = validateUuidArg(contract, "ingredient-id", (line as Record<string, unknown>)?.ingredient_id);
        if (err) return err;
      }
    }
  }
  return null;
}

function recipeBaseIngredientsError(contract: CommandContract, ingredients: unknown) {
  if (!Array.isArray(ingredients)) return null;
  for (const ing of ingredients) {
    const row = (ing ?? {}) as Record<string, unknown>;
    if (row.ingredient_id === undefined || row.ingredient_id === null) continue;
    const err = validateUuidArg(contract, "ingredient-id", row.ingredient_id);
    if (err) return err;
  }
  return null;
}

function deleteGate(contract: CommandContract, a: { reason?: string; confirm?: boolean }) {
  if (typeof a.reason !== "string" || a.reason.trim() === "") {
    return errorResult(contract, "delete requires reason (non-empty string) and confirm:true", "validation");
  }
  if (a.confirm !== true) {
    return errorResult(contract, "delete requires confirm:true", "validation");
  }
  return null;
}

function reasonConfirmGate(contract: CommandContract, action: string, a: { reason?: string; confirm?: boolean }) {
  if (typeof a.reason !== "string" || a.reason.trim() === "") {
    return errorResult(contract, `${action} requires reason (non-empty string) and confirm:true`, "validation");
  }
  if (a.confirm !== true) {
    return errorResult(contract, `${action} requires confirm:true`, "validation");
  }
  return null;
}

function optionalUuidError(contract: CommandContract, name: string, value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  return validateUuidArg(contract, name, value);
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
      const data = contract.method === "GET"
        ? await client.get(requestPath)
        : contract.method === "PUT"
          ? await client.put(requestPath, body as Record<string, unknown>)
          : contract.method === "PATCH"
            ? await client.patch(requestPath, body as Record<string, unknown>)
            : contract.method === "DELETE"
              ? await client.delete(requestPath, body as Record<string, unknown>)
              : await client.post(requestPath, body as Record<string, unknown>);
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
    content: [{ type: "text" as const, text: JSON.stringify({ ok: true, message: "waro-mcp alive — 81 tools available" }) }],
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
  server.registerTool("menu_products", { description: menuProducts.description, inputSchema: z.object({ page: z.number().int().min(1).default(1).describe("Page number"), limit: z.number().int().min(1).max(250).default(50).describe("Items per page 1-250"), search: z.string().optional().describe("Search by name or description"), category_id: z.string().optional().describe("Category UUID"), is_available: z.boolean().optional(), is_resale: z.boolean().optional(), is_combo: z.boolean().optional(), station_id: z.string().optional().describe("Kitchen station UUID"), is_available_online: z.boolean().optional(), is_available_table_qr: z.boolean().optional(), has_recipe: z.boolean().optional(), include_all_types: z.boolean().optional().describe("Include menu and resale products"), sort: z.enum(["created_at_desc","created_at_asc","name_asc","name_desc","price_asc","price_desc","margin_asc","margin_desc"]).optional().describe("Sort order"), offset: z.number().int().min(0).optional().describe("Deprecated: use page/limit"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.offset !== undefined) return errorResult(menuProducts, "offset is deprecated; use page/limit", "validation");
    if (a.category_id !== undefined) { const idError = validateUuidArg(menuProducts, "category-id", a.category_id); if (idError) return idError; }
    if (a.station_id !== undefined) { const idError = validateUuidArg(menuProducts, "station-id", a.station_id); if (idError) return idError; }
    const query = queryParams({ page: a.page, limit: a.limit, search: a.search, category_id: a.category_id, is_available: a.is_available, is_resale: a.is_resale, is_combo: a.is_combo, station_id: a.station_id, is_available_online: a.is_available_online, is_available_table_qr: a.is_available_table_qr, has_recipe: a.has_recipe, include_all_types: a.include_all_types, sort: a.sort });
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuProducts, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: withQuery(menuProducts.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuProducts, {}, a.fields, { query });
  });

  const menuRecipes = requireContract("menu recipes");
  server.registerTool("menu_recipes", { description: menuRecipes.description, inputSchema: z.object({ page: z.number().int().min(1).default(1).describe("Page number"), limit: z.number().int().min(1).max(250).default(50).describe("Items per page 1-250"), search: z.string().optional(), is_active: z.boolean().optional(), include_ingredients: z.boolean().optional().describe("Include template ingredients"), offset: z.number().int().min(0).optional().describe("Deprecated: use page/limit"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.offset !== undefined) return errorResult(menuRecipes, "offset is deprecated; use page/limit", "validation");
    const query = queryParams({ page: a.page, limit: a.limit, search: a.search, is_active: a.is_active, include_ingredients: a.include_ingredients });
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuRecipes, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: withQuery(menuRecipes.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuRecipes, {}, a.fields, { query });
  });

  const menuModifiers = requireContract("menu modifiers");
  server.registerTool("menu_modifiers", { description: menuModifiers.description, inputSchema: z.object({ page: z.number().int().min(1).default(1).describe("Page number"), limit: z.number().int().min(1).max(250).default(50).describe("Items per page 1-250"), search: z.string().optional(), product_id: z.string().optional().describe("Filter by associated product UUID"), is_required: z.boolean().optional(), estado: z.enum(["activo","archivado","todos"]).optional().describe("Filter by estado: activo/archivado/todos"), offset: z.number().int().min(0).optional().describe("Deprecated: use page/limit"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.offset !== undefined) return errorResult(menuModifiers, "offset is deprecated; use page/limit", "validation");
    if (a.product_id !== undefined) { const idError = validateUuidArg(menuModifiers, "product-id", a.product_id); if (idError) return idError; }
    const query = queryParams({ page: a.page, limit: a.limit, search: a.search, product_id: a.product_id, is_required: a.is_required, estado: a.estado });
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuModifiers, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: withQuery(menuModifiers.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuModifiers, {}, a.fields, { query });
  });

  const menuProductGet = requireContract("menu product get");
  server.registerTool("menu_product_get", { description: menuProductGet.description, inputSchema: z.object({ product_id: z.string().describe("Product UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuProductGet, "product-id", a.product_id);
    if (idError) return idError;
    const path = `/v1/agent/menu/products/${a.product_id}`;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuProductGet, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path }, null, 2) }] };
    }
    return callWithAgent(menuProductGet, {}, a.fields, { path });
  });

  const menuProductStats = requireContract("menu product stats");
  server.registerTool("menu_product_stats", { description: menuProductStats.description, inputSchema: z.object({ fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuProductStats, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path: menuProductStats.path }, null, 2) }] };
    }
    return callWithAgent(menuProductStats, {}, a.fields);
  });

  const menuModifierGroupGet = requireContract("menu modifier group get");
  server.registerTool("menu_modifier_group_get", { description: menuModifierGroupGet.description, inputSchema: z.object({ group_id: z.string().describe("Modifier group UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuModifierGroupGet, "group-id", a.group_id);
    if (idError) return idError;
    const path = `/v1/agent/menu/modifier-groups/${a.group_id}`;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuModifierGroupGet, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path }, null, 2) }] };
    }
    return callWithAgent(menuModifierGroupGet, {}, a.fields, { path });
  });

  const menuModifierGroupStats = requireContract("menu modifier group stats");
  server.registerTool("menu_modifier_group_stats", { description: menuModifierGroupStats.description, inputSchema: z.object({ fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuModifierGroupStats, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path: menuModifierGroupStats.path }, null, 2) }] };
    }
    return callWithAgent(menuModifierGroupStats, {}, a.fields);
  });

  const menuRecipeBaseGet = requireContract("menu recipe base get");
  server.registerTool("menu_recipe_base_get", { description: menuRecipeBaseGet.description, inputSchema: z.object({ recipe_base_id: z.string().describe("Recipe base UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuRecipeBaseGet, "recipe-base-id", a.recipe_base_id);
    if (idError) return idError;
    const path = `/v1/agent/menu/recipe-bases/${a.recipe_base_id}`;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuRecipeBaseGet, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path }, null, 2) }] };
    }
    return callWithAgent(menuRecipeBaseGet, {}, a.fields, { path });
  });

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

  const menuCategoriesList = requireContract("menu categories list");
  server.registerTool("menu_categories_list", { description: menuCategoriesList.description, inputSchema: z.object({ search: z.string().optional().describe("Filter by name (case-insensitive partial match)"), limit: z.number().int().min(1).max(500).default(250), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const query = { search: a.search, limit: String(a.limit) };
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuCategoriesList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path: withQuery(menuCategoriesList.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuCategoriesList, {}, a.fields, { query });
  });

  const menuCheckName = requireContract("menu check name");
  server.registerTool("menu_check_name", { description: menuCheckName.description, inputSchema: z.object({ entity: z.enum(["recipe-bases", "modifier-groups", "products", "categories"]).describe("Menu entity type"), name: z.string().describe("Name to check"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuCheckName, "name", a.name);
    if (nameError) return nameError;
    const query = { entity: a.entity, name: a.name.trim() };
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuCheckName, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path: withQuery(menuCheckName.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuCheckName, {}, a.fields, { query });
  });

  const menuCategoryDeleteImpact = requireContract("menu category delete impact");
  server.registerTool("menu_category_delete_impact", { description: menuCategoryDeleteImpact.description, inputSchema: z.object({ category_id: z.string().describe("Category UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuCategoryDeleteImpact, "category-id", a.category_id);
    if (idError) return idError;
    const path = `/v1/agent/menu/categories/${a.category_id}/delete-impact`;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuCategoryDeleteImpact, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, path }, null, 2) }] };
    }
    return callWithAgent(menuCategoryDeleteImpact, {}, a.fields, { path });
  });

  const menuProductCreate = requireContract("menu product create");
  server.registerTool("menu_product_create", { description: menuProductCreate.description, inputSchema: z.object({ ...productBaseInputShape, ...productCreateOnlyShape, fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuProductCreate, "name", a.name);
    if (nameError) return nameError;
    if (a.price === undefined) return errorResult(menuProductCreate, "price is required on create", "validation");
    if (a.category_id === undefined) return errorResult(menuProductCreate, "category_id is required on create", "validation");
    const categoryError = validateUuidArg(menuProductCreate, "category-id", a.category_id);
    if (categoryError) return categoryError;
    const refsError = productRefsError(menuProductCreate, a);
    if (refsError) return refsError;
    const fieldsError = fieldsValidationError(menuProductCreate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, PRODUCT_WRITE_KEYS);
    if (a.dry_run) return dryRunResult(menuProductCreate.method, menuProductCreate.path, body);
    return callWithAgent(menuProductCreate, body, a.fields);
  });

  const menuProductUpdate = requireContract("menu product update");
  server.registerTool("menu_product_update", { description: menuProductUpdate.description, inputSchema: z.object({ product_id: z.string().describe("Product UUID"), ...productBaseInputShape, fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuProductUpdate, "product-id", a.product_id);
    if (idError) return idError;
    if (a.name !== undefined) { const nameError = requireNonEmpty(menuProductUpdate, "name", a.name); if (nameError) return nameError; }
    const refsError = productRefsError(menuProductUpdate, a);
    if (refsError) return refsError;
    const fieldsError = fieldsValidationError(menuProductUpdate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, PRODUCT_UPDATE_KEYS);
    const path = `/v1/agent/menu/products/${a.product_id}`;
    if (a.dry_run) return dryRunResult(menuProductUpdate.method, path, body);
    return callWithAgent(menuProductUpdate, body, a.fields, { path });
  });

  const menuProductDelete = requireContract("menu product delete");
  server.registerTool("menu_product_delete", { description: menuProductDelete.description, inputSchema: z.object({ product_id: z.string().describe("Product UUID"), reason: z.string().optional().describe("Required deletion reason"), confirm: z.boolean().optional().describe("Must be true to confirm deletion"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: DESTRUCTIVE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuProductDelete, "product-id", a.product_id);
    if (idError) return idError;
    const gateError = deleteGate(menuProductDelete, a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuProductDelete, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/products/${a.product_id}`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuProductDelete.method, path, body);
    return callWithAgent(menuProductDelete, body, a.fields, { path });
  });

  const menuCategoryCreate = requireContract("menu category create");
  server.registerTool("menu_category_create", { description: menuCategoryCreate.description, inputSchema: z.object({ name: z.string().optional().describe("Category name (required)"), description: z.string().nullable().optional(), color: z.string().nullable().optional().describe("POS card color #RRGGBB or null"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuCategoryCreate, "name", a.name);
    if (nameError) return nameError;
    const fieldsError = fieldsValidationError(menuCategoryCreate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, ["name", "description", "color"]);
    if (a.dry_run) return dryRunResult(menuCategoryCreate.method, menuCategoryCreate.path, body);
    return callWithAgent(menuCategoryCreate, body, a.fields);
  });

  const menuCategoryUpdate = requireContract("menu category update");
  server.registerTool("menu_category_update", { description: menuCategoryUpdate.description, inputSchema: z.object({ category_id: z.string().describe("Category UUID"), name: z.string().optional(), description: z.string().nullable().optional(), color: z.string().nullable().optional().describe("POS card color #RRGGBB; null clears"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuCategoryUpdate, "category-id", a.category_id);
    if (idError) return idError;
    if (a.name !== undefined) { const nameError = requireNonEmpty(menuCategoryUpdate, "name", a.name); if (nameError) return nameError; }
    const fieldsError = fieldsValidationError(menuCategoryUpdate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, ["name", "description", "color"]);
    const path = `/v1/agent/menu/categories/${a.category_id}`;
    if (a.dry_run) return dryRunResult(menuCategoryUpdate.method, path, body);
    return callWithAgent(menuCategoryUpdate, body, a.fields, { path });
  });

  const menuCategoryDelete = requireContract("menu category delete");
  server.registerTool("menu_category_delete", { description: menuCategoryDelete.description, inputSchema: z.object({ category_id: z.string().describe("Category UUID"), reason: z.string().optional().describe("Required deletion reason"), confirm: z.boolean().optional().describe("Must be true to confirm deletion"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: DESTRUCTIVE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuCategoryDelete, "category-id", a.category_id);
    if (idError) return idError;
    const gateError = deleteGate(menuCategoryDelete, a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuCategoryDelete, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/categories/${a.category_id}`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuCategoryDelete.method, path, body);
    return callWithAgent(menuCategoryDelete, body, a.fields, { path });
  });

  const modifierGroupFields = { name: z.string().optional().describe("Modifier group name (required on create)"), min_qty: z.number().int().min(0).optional(), max_qty: z.number().int().min(1).optional(), is_required: z.boolean().optional(), sort_order: z.number().int().min(0).optional(), product_ids: z.array(z.string()).optional().describe("Associated product UUIDs"), modifiers: z.array(modifierSchema).optional().describe("Modifier options in this group") };
  const MODIFIER_GROUP_WRITE_KEYS = ["name", "min_qty", "max_qty", "is_required", "sort_order", "product_ids", "modifiers"];

  const menuModifierGroupCreate = requireContract("menu modifier group create");
  server.registerTool("menu_modifier_group_create", { description: menuModifierGroupCreate.description, inputSchema: z.object({ ...modifierGroupFields, fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuModifierGroupCreate, "name", a.name);
    if (nameError) return nameError;
    const productIdsError = validateUuidList(menuModifierGroupCreate, "product-id", a.product_ids);
    if (productIdsError) return productIdsError;
    const modifierError = modifierRefsError(menuModifierGroupCreate, a.modifiers);
    if (modifierError) return modifierError;
    const fieldsError = fieldsValidationError(menuModifierGroupCreate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, MODIFIER_GROUP_WRITE_KEYS);
    if (a.dry_run) return dryRunResult(menuModifierGroupCreate.method, menuModifierGroupCreate.path, body);
    return callWithAgent(menuModifierGroupCreate, body, a.fields);
  });

  const menuModifierGroupUpdate = requireContract("menu modifier group update");
  server.registerTool("menu_modifier_group_update", { description: menuModifierGroupUpdate.description, inputSchema: z.object({ group_id: z.string().describe("Modifier group UUID"), ...modifierGroupFields, fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuModifierGroupUpdate, "group-id", a.group_id);
    if (idError) return idError;
    if (a.name !== undefined) { const nameError = requireNonEmpty(menuModifierGroupUpdate, "name", a.name); if (nameError) return nameError; }
    const productIdsError = validateUuidList(menuModifierGroupUpdate, "product-id", a.product_ids);
    if (productIdsError) return productIdsError;
    const modifierError = modifierRefsError(menuModifierGroupUpdate, a.modifiers);
    if (modifierError) return modifierError;
    const fieldsError = fieldsValidationError(menuModifierGroupUpdate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, MODIFIER_GROUP_WRITE_KEYS);
    const path = `/v1/agent/menu/modifier-groups/${a.group_id}`;
    if (a.dry_run) return dryRunResult(menuModifierGroupUpdate.method, path, body);
    return callWithAgent(menuModifierGroupUpdate, body, a.fields, { path });
  });

  const menuModifierGroupDelete = requireContract("menu modifier group delete");
  server.registerTool("menu_modifier_group_delete", { description: menuModifierGroupDelete.description, inputSchema: z.object({ group_id: z.string().describe("Modifier group UUID"), reason: z.string().optional().describe("Required deletion reason"), confirm: z.boolean().optional().describe("Must be true to confirm deletion"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: DESTRUCTIVE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuModifierGroupDelete, "group-id", a.group_id);
    if (idError) return idError;
    const gateError = deleteGate(menuModifierGroupDelete, a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuModifierGroupDelete, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/modifier-groups/${a.group_id}`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuModifierGroupDelete.method, path, body);
    return callWithAgent(menuModifierGroupDelete, body, a.fields, { path });
  });

  const recipeBaseFields = { name: z.string().optional().describe("Recipe base name (required on create)"), description: z.string().nullable().optional(), is_active: z.boolean().optional(), rendimiento_total: z.number().min(0).optional(), unidad_rendimiento: z.string().optional(), ingredients: z.array(recipeBaseIngredientSchema).optional().describe("Template ingredients") };
  const RECIPE_BASE_WRITE_KEYS = ["name", "description", "is_active", "rendimiento_total", "unidad_rendimiento", "ingredients"];

  const menuRecipeBaseCreate = requireContract("menu recipe base create");
  server.registerTool("menu_recipe_base_create", { description: menuRecipeBaseCreate.description, inputSchema: z.object({ ...recipeBaseFields, fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuRecipeBaseCreate, "name", a.name);
    if (nameError) return nameError;
    const ingredientsError = recipeBaseIngredientsError(menuRecipeBaseCreate, a.ingredients);
    if (ingredientsError) return ingredientsError;
    const fieldsError = fieldsValidationError(menuRecipeBaseCreate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, RECIPE_BASE_WRITE_KEYS);
    if (a.dry_run) return dryRunResult(menuRecipeBaseCreate.method, menuRecipeBaseCreate.path, body);
    return callWithAgent(menuRecipeBaseCreate, body, a.fields);
  });

  const menuRecipeBaseUpdate = requireContract("menu recipe base update");
  server.registerTool("menu_recipe_base_update", { description: menuRecipeBaseUpdate.description, inputSchema: z.object({ recipe_base_id: z.string().describe("Recipe base UUID"), ...recipeBaseFields, fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuRecipeBaseUpdate, "recipe-base-id", a.recipe_base_id);
    if (idError) return idError;
    if (a.name !== undefined) { const nameError = requireNonEmpty(menuRecipeBaseUpdate, "name", a.name); if (nameError) return nameError; }
    const ingredientsError = recipeBaseIngredientsError(menuRecipeBaseUpdate, a.ingredients);
    if (ingredientsError) return ingredientsError;
    const fieldsError = fieldsValidationError(menuRecipeBaseUpdate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, RECIPE_BASE_WRITE_KEYS);
    const path = `/v1/agent/menu/recipe-bases/${a.recipe_base_id}`;
    if (a.dry_run) return dryRunResult(menuRecipeBaseUpdate.method, path, body);
    return callWithAgent(menuRecipeBaseUpdate, body, a.fields, { path });
  });

  const menuRecipeBaseDelete = requireContract("menu recipe base delete");
  server.registerTool("menu_recipe_base_delete", { description: menuRecipeBaseDelete.description, inputSchema: z.object({ recipe_base_id: z.string().describe("Recipe base UUID"), reason: z.string().optional().describe("Required deletion reason"), confirm: z.boolean().optional().describe("Must be true to confirm deletion"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: DESTRUCTIVE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuRecipeBaseDelete, "recipe-base-id", a.recipe_base_id);
    if (idError) return idError;
    const gateError = deleteGate(menuRecipeBaseDelete, a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuRecipeBaseDelete, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/recipe-bases/${a.recipe_base_id}`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuRecipeBaseDelete.method, path, body);
    return callWithAgent(menuRecipeBaseDelete, body, a.fields, { path });
  });

  const menuStationsList = requireContract("menu stations list");
  server.registerTool("menu_stations_list", { description: menuStationsList.description, inputSchema: z.object({ fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuStationsList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: menuStationsList.path }, null, 2) }] };
    }
    return callWithAgent(menuStationsList, {}, a.fields);
  });

  const menuCategoryStationList = requireContract("menu category station list");
  server.registerTool("menu_category_station_list", { description: menuCategoryStationList.description, inputSchema: z.object({ fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuCategoryStationList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: menuCategoryStationList.path }, null, 2) }] };
    }
    return callWithAgent(menuCategoryStationList, {}, a.fields);
  });

  const menuTaxConfigGet = requireContract("menu tax config get");
  server.registerTool("menu_tax_config_get", { description: menuTaxConfigGet.description, inputSchema: z.object({ fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuTaxConfigGet, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: menuTaxConfigGet.path }, null, 2) }] };
    }
    return callWithAgent(menuTaxConfigGet, {}, a.fields);
  });

  const menuIngredientsList = requireContract("menu ingredients list");
  server.registerTool("menu_ingredients_list", { description: menuIngredientsList.description, inputSchema: z.object({ page: z.number().int().min(1).default(1).describe("Page number"), limit: z.number().int().min(1).max(250).default(50).describe("Items per page 1-250"), search: z.string().optional().describe("Search by name or description"), category: z.string().optional().describe("Filter by ingredient category"), type: z.enum(["food","service","supply"]).optional().describe("Filter by ingredient type"), is_resale: z.boolean().optional().describe("Filter resale ingredients"), show_archived: z.boolean().optional().describe("When true, return archived ingredients"), unit: z.string().optional().describe("Filter by unit of measure"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const query = queryParams({ page: a.page, limit: a.limit, search: a.search, category: a.category, type: a.type, is_resale: a.is_resale, show_archived: a.show_archived, unit: a.unit });
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuIngredientsList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: withQuery(menuIngredientsList.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuIngredientsList, {}, a.fields, { query });
  });

  const menuIngredientMatch = requireContract("menu ingredient match");
  server.registerTool("menu_ingredient_match", { description: menuIngredientMatch.description, inputSchema: z.object({ name: z.string().describe("Ingredient name to match"), threshold: z.number().min(0.1).max(1).default(0.35).describe("Minimum pg_trgm similarity 0.1-1.0"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuIngredientMatch, "name", a.name);
    if (nameError) return nameError;
    const query = { name: a.name.trim(), threshold: String(a.threshold) };
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuIngredientMatch, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: withQuery(menuIngredientMatch.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuIngredientMatch, {}, a.fields, { query });
  });

  const menuIngredientGet = requireContract("menu ingredient get");
  server.registerTool("menu_ingredient_get", { description: menuIngredientGet.description, inputSchema: z.object({ ingredient_id: z.string().describe("Ingredient UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuIngredientGet, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    const path = `/v1/agent/menu/ingredients/${a.ingredient_id}`;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuIngredientGet, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path }, null, 2) }] };
    }
    return callWithAgent(menuIngredientGet, {}, a.fields, { path });
  });

  const menuIngredientVariants = requireContract("menu ingredient variants");
  server.registerTool("menu_ingredient_variants", { description: menuIngredientVariants.description, inputSchema: z.object({ ingredient_id: z.string().describe("Base ingredient UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuIngredientVariants, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    const path = `/v1/agent/menu/ingredients/${a.ingredient_id}/variants`;
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuIngredientVariants, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path }, null, 2) }] };
    }
    return callWithAgent(menuIngredientVariants, {}, a.fields, { path });
  });

  const menuWarehouseCategoriesList = requireContract("menu warehouse categories list");
  server.registerTool("menu_warehouse_categories_list", { description: menuWarehouseCategoriesList.description, inputSchema: z.object({ search: z.string().optional().describe("Filter by normalized category name"), limit: z.number().int().min(1).max(250).default(100).describe("Max results 1-250"), include_archived: z.boolean().default(false).describe("Include archived categories"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const query = queryParams({ search: a.search, limit: a.limit, include_archived: a.include_archived });
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuWarehouseCategoriesList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: withQuery(menuWarehouseCategoriesList.path, query) }, null, 2) }] };
    }
    return callWithAgent(menuWarehouseCategoriesList, {}, a.fields, { query });
  });

  const menuPurchaseUnitsByIngredient = requireContract("menu purchase units by ingredient");
  server.registerTool("menu_purchase_units_by_ingredient", { description: menuPurchaseUnitsByIngredient.description, inputSchema: z.object({ ingredient_id: z.string().describe("Ingredient UUID"), active_only: z.boolean().default(true).describe("Only active purchase units (default true)"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuPurchaseUnitsByIngredient, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    const path = `/v1/agent/menu/purchase-units/by-ingredient/${a.ingredient_id}`;
    const query = { active_only: String(a.active_only) };
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuPurchaseUnitsByIngredient, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: withQuery(path, query) }, null, 2) }] };
    }
    return callWithAgent(menuPurchaseUnitsByIngredient, {}, a.fields, { path, query });
  });

  const menuIncompleteResaleList = requireContract("menu incomplete resale list");
  server.registerTool("menu_incomplete_resale_list", { description: menuIncompleteResaleList.description, inputSchema: z.object({ fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: READ_ONLY_ANNOTATIONS }, async (a) => {
    if (a.dry_run) {
      const fieldsError = fieldsValidationError(menuIncompleteResaleList, a.fields);
      if (fieldsError) return fieldsError;
      return { content: [{ type: "text" as const, text: JSON.stringify({ dry_run: true, method: "GET", path: menuIncompleteResaleList.path }, null, 2) }] };
    }
    return callWithAgent(menuIncompleteResaleList, {}, a.fields);
  });

  const menuProductSetImage = requireContract("menu product set image");
  server.registerTool("menu_product_set_image", { description: menuProductSetImage.description, inputSchema: z.object({ source_url: z.string().url().describe("Public https URL of a JPEG/PNG/WebP image (max 5MB); source_url only, no base64/multipart"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const sourceUrl = a.source_url.trim();
    if (/^data:/i.test(sourceUrl) || /;base64,/i.test(sourceUrl)) {
      return errorResult(menuProductSetImage, "source_url must be a public https URL; data: URIs and base64 are not supported", "validation");
    }
    const fieldsError = fieldsValidationError(menuProductSetImage, a.fields);
    if (fieldsError) return fieldsError;
    const body = { source_url: sourceUrl };
    if (a.dry_run) return dryRunResult(menuProductSetImage.method, menuProductSetImage.path, body);
    return callWithAgent(menuProductSetImage, body, a.fields);
  });

  const menuProductConvertToResale = requireContract("menu product convert to resale");
  server.registerTool("menu_product_convert_to_resale", { description: menuProductConvertToResale.description, inputSchema: z.object({ product_id: z.string().describe("Product UUID"), resale_unit_weight_gr: z.number().positive().describe("Weight/volume per und for the linked resale ingredient (>0)"), resale_unit_weight_unit: z.enum(["gr","ml"]).default("gr").describe("Unit for resale_unit_weight_gr"), resale_ingredient_type: z.enum(["food","supply"]).default("food").describe("Type for the auto-created resale ingredient"), resale_ingredient_category: z.string().max(255).optional().describe("Ingredient category label; defaults to product category or Reventa"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuProductConvertToResale, "product-id", a.product_id);
    if (idError) return idError;
    const fieldsError = fieldsValidationError(menuProductConvertToResale, a.fields);
    if (fieldsError) return fieldsError;
    const trimmedCategory = typeof a.resale_ingredient_category === "string" ? a.resale_ingredient_category.trim() : "";
    const ingredientDraft: Record<string, unknown> = {
      name: "<product name>",
      unit: "und",
      type: a.resale_ingredient_type,
      ...(trimmedCategory ? { category: trimmedCategory } : {}),
      is_resale: true,
      unit_weight_gr: a.resale_unit_weight_gr,
      unit_weight_unit: a.resale_unit_weight_unit,
      purchase_units: [{ purchase_unit: "und", is_default: true }],
    };
    const productPath = `/v1/agent/menu/products/${a.product_id}`;
    const productDraftBody = { is_resale: true, allow_modifiers: false, ingredients: [{ ingredient_id: "<ingredient_id from step 1>", quantity: 1, unit: "und" }] };
    if (a.dry_run) {
      return {
        content: [{ type: "text" as const, text: JSON.stringify({
          dry_run: true,
          method: "POST",
          path: "/v1/agent/menu/ingredients",
          body: ingredientDraft,
          calls: [
            { method: "POST", path: "/v1/agent/menu/ingredients", body: ingredientDraft },
            { method: "PUT", path: productPath, body: productDraftBody },
          ],
          requires_scopes: ["warehouse:write", "menu:write"],
        }, null, 2) }],
      };
    }
    try {
      const client = getClient();
      const productResp = await client.get(productPath) as Record<string, unknown>;
      const product = (productResp?.["data"] ?? null) as Record<string, unknown> | null;
      if (!product || typeof product !== "object" || typeof product["id"] !== "string" || typeof product["name"] !== "string" || product["name"].trim() === "") {
        return errorResult(menuProductConvertToResale, "Could not load product for conversion", "api");
      }
      if (product["is_resale"] === true) return errorResult(menuProductConvertToResale, "Product is already resale (is_resale=true)", "validation");
      if (product["open_priced"] === true) return errorResult(menuProductConvertToResale, "Open-priced products cannot be converted to resale", "validation");
      if (product["is_combo"] === true) return errorResult(menuProductConvertToResale, "Combos cannot be converted to resale", "validation");
      const hasRecipeBases = (Array.isArray(product["recipe_bases"]) && product["recipe_bases"].length > 0)
        || (Array.isArray(product["recipe_base_ids"]) && product["recipe_base_ids"].length > 0);
      const hasIngredients = Array.isArray(product["ingredients"]) && product["ingredients"].length > 0;
      if (hasRecipeBases || hasIngredients || product["product_base_type_id"]) {
        return errorResult(menuProductConvertToResale, "Product has ingredients or recipe bases; remove them before converting to resale", "validation");
      }
      const hasModifierGroups = Array.isArray(product["modifier_groups"]) && product["modifier_groups"].length > 0;
      if (hasModifierGroups) return errorResult(menuProductConvertToResale, "Remove assigned modifier groups before converting to resale", "validation");
      const productCategory = typeof product["category_name"] === "string" ? product["category_name"].trim() : "";
      const ingredientBody = { ...ingredientDraft, name: product["name"].trim(), category: trimmedCategory || productCategory || "Reventa" };
      let ingredientResp: Record<string, unknown>;
      try {
        ingredientResp = await client.post("/v1/agent/menu/ingredients", ingredientBody) as Record<string, unknown>;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return errorResult(menuProductConvertToResale, `Ingredient creation failed: ${msg}`, errorKind(msg));
      }
      const created = (ingredientResp?.["data"] ?? null) as Record<string, unknown> | null;
      const ingredientId = created && typeof created["id"] === "string" ? created["id"] : "";
      if (!ingredientId) return errorResult(menuProductConvertToResale, "Ingredient creation returned no id; conversion aborted", "api");
      const updateBody = { is_resale: true, allow_modifiers: false, ingredients: [{ ingredient_id: ingredientId, quantity: 1, unit: "und" }] };
      let updateResp: Record<string, unknown>;
      try {
        updateResp = await client.put(productPath, updateBody) as Record<string, unknown>;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        let rollbackNote: string;
        try {
          await client.delete(`/v1/agent/menu/ingredients/${ingredientId}`, { reason: `rollback: convert product ${a.product_id} to resale failed` });
          rollbackNote = `created ingredient ${ingredientId} was rolled back`;
        } catch (cleanupErr) {
          const cleanupMsg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
          rollbackNote = `orphan ingredient ${ingredientId} remains; cleanup failed: ${cleanupMsg}`;
        }
        return errorResult(menuProductConvertToResale, `Product update failed: ${msg}; ${rollbackNote}`, errorKind(msg));
      }
      const updateData = (updateResp?.["data"] ?? null) as Record<string, unknown> | null;
      const enriched = updateData && typeof updateData === "object"
        ? { ...updateResp, data: { ...updateData, resale_ingredient_id: ingredientId } }
        : updateResp;
      const envelope = toAgentJson(menuProductConvertToResale, enriched, a.fields);
      return { content: [{ type: "text" as const, text: JSON.stringify(envelope, null, 2) }] };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return errorResult(menuProductConvertToResale, msg, errorKind(msg));
    }
  });

  const ingredientPurchaseUnitChoiceSchema = z.object({
    purchase_unit: z.string().min(1).max(50).describe("Purchase unit key from catalog (paquete, caja, docena, bulto)"),
    is_default: z.boolean().optional().describe("Default purchase unit for this ingredient"),
  });
  const ingredientWriteShape = {
    name: z.string().optional().describe("Ingredient name (required on create)"),
    unit: z.string().optional().describe("Base unit: food gr/ml/kg/und/lt; service hr/und; supply und"),
    category: z.string().max(255).nullable().optional().describe("Ingredient category label; null clears on update"),
    warehouse_category_id: z.string().nullable().optional().describe("Warehouse category UUID"),
    costo_unitario: z.number().min(0).nullable().optional().describe("Unit cost >= 0"),
    parent_id: z.string().nullable().optional().describe("Global base ingredient UUID; empty string clears on update"),
    is_resale: z.boolean().nullable().optional().describe("Mark as resale item (requires unit 'und')"),
    unit_weight_gr: z.number().min(0).nullable().optional().describe("Weight/volume per base unit"),
    unit_weight_unit: z.enum(["gr", "ml"]).nullable().optional().describe("Unit for unit_weight_gr: gr or ml"),
    purchase_units: z.array(ingredientPurchaseUnitChoiceSchema).nullable().optional().describe("Purchase units to create (update only adds if none exist)"),
  };
  const INGREDIENT_CREATE_KEYS = ["name", "unit", "type", "category", "warehouse_category_id", "costo_unitario", "parent_id", "is_resale", "unit_weight_gr", "unit_weight_unit", "purchase_units"];
  const INGREDIENT_UPDATE_KEYS = ["name", "unit", "category", "warehouse_category_id", "costo_unitario", "parent_id", "is_resale", "unit_weight_gr", "unit_weight_unit", "purchase_units"];

  function ingredientPurchaseUnitsError(contract: CommandContract, purchaseUnits: unknown) {
    if (!Array.isArray(purchaseUnits)) return null;
    for (const pu of purchaseUnits) {
      const row = (pu ?? {}) as Record<string, unknown>;
      const err = requireNonEmpty(contract, "purchase_unit", row.purchase_unit);
      if (err) return err;
    }
    return null;
  }

  const menuIngredientCreate = requireContract("menu ingredient create");
  server.registerTool("menu_ingredient_create", { description: menuIngredientCreate.description, inputSchema: z.object({ ...ingredientWriteShape, type: z.enum(["food", "service", "supply"]).optional().describe("Ingredient type: food | service | supply"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuIngredientCreate, "name", a.name);
    if (nameError) return nameError;
    const unitError = requireNonEmpty(menuIngredientCreate, "unit", a.unit);
    if (unitError) return unitError;
    for (const [name, value] of [["warehouse-category-id", a.warehouse_category_id], ["parent-id", a.parent_id]] as Array<[string, unknown]>) {
      const refError = optionalUuidError(menuIngredientCreate, name, value);
      if (refError) return refError;
    }
    const purchaseUnitsError = ingredientPurchaseUnitsError(menuIngredientCreate, a.purchase_units);
    if (purchaseUnitsError) return purchaseUnitsError;
    const fieldsError = fieldsValidationError(menuIngredientCreate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, INGREDIENT_CREATE_KEYS);
    if (a.dry_run) return dryRunResult(menuIngredientCreate.method, menuIngredientCreate.path, body);
    return callWithAgent(menuIngredientCreate, body, a.fields);
  });

  const menuIngredientUpdate = requireContract("menu ingredient update");
  server.registerTool("menu_ingredient_update", { description: menuIngredientUpdate.description, inputSchema: z.object({ ingredient_id: z.string().describe("Ingredient UUID"), ...ingredientWriteShape, fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuIngredientUpdate, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    if (a.name !== undefined) { const nameError = requireNonEmpty(menuIngredientUpdate, "name", a.name); if (nameError) return nameError; }
    if (a.unit !== undefined) { const unitError = requireNonEmpty(menuIngredientUpdate, "unit", a.unit); if (unitError) return unitError; }
    for (const [name, value] of [["warehouse-category-id", a.warehouse_category_id], ["parent-id", a.parent_id]] as Array<[string, unknown]>) {
      const refError = optionalUuidError(menuIngredientUpdate, name, value);
      if (refError) return refError;
    }
    const purchaseUnitsError = ingredientPurchaseUnitsError(menuIngredientUpdate, a.purchase_units);
    if (purchaseUnitsError) return purchaseUnitsError;
    const fieldsError = fieldsValidationError(menuIngredientUpdate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, INGREDIENT_UPDATE_KEYS);
    const path = `/v1/agent/menu/ingredients/${a.ingredient_id}`;
    if (a.dry_run) return dryRunResult(menuIngredientUpdate.method, path, body);
    return callWithAgent(menuIngredientUpdate, body, a.fields, { path });
  });

  const menuIngredientArchive = requireContract("menu ingredient archive");
  server.registerTool("menu_ingredient_archive", { description: menuIngredientArchive.description, inputSchema: z.object({ ingredient_id: z.string().describe("Ingredient UUID"), reason: z.string().optional().describe("Required archive reason"), confirm: z.boolean().optional().describe("Must be true to confirm archive"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuIngredientArchive, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    const gateError = reasonConfirmGate(menuIngredientArchive, "archive", a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuIngredientArchive, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/ingredients/${a.ingredient_id}/archive`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuIngredientArchive.method, path, body);
    return callWithAgent(menuIngredientArchive, body, a.fields, { path });
  });

  const menuIngredientRestore = requireContract("menu ingredient restore");
  server.registerTool("menu_ingredient_restore", { description: menuIngredientRestore.description, inputSchema: z.object({ ingredient_id: z.string().describe("Ingredient UUID"), reason: z.string().optional().describe("Required restore reason"), confirm: z.boolean().optional().describe("Must be true to confirm restore"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuIngredientRestore, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    const gateError = reasonConfirmGate(menuIngredientRestore, "restore", a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuIngredientRestore, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/ingredients/${a.ingredient_id}/restore`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuIngredientRestore.method, path, body);
    return callWithAgent(menuIngredientRestore, body, a.fields, { path });
  });

  const menuIngredientUnitWeight = requireContract("menu ingredient unit weight");
  server.registerTool("menu_ingredient_unit_weight", { description: menuIngredientUnitWeight.description, inputSchema: z.object({ ingredient_id: z.string().describe("Ingredient UUID"), unit_weight_gr: z.number().min(0).nullable().optional().describe("Weight/volume per base unit in gr; null clears"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuIngredientUnitWeight, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    if (a.unit_weight_gr === undefined) return errorResult(menuIngredientUnitWeight, "unit_weight_gr is required (number >= 0 or null)", "validation");
    const fieldsError = fieldsValidationError(menuIngredientUnitWeight, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/ingredients/${a.ingredient_id}/unit-weight`;
    const body = { unit_weight_gr: a.unit_weight_gr };
    if (a.dry_run) return dryRunResult(menuIngredientUnitWeight.method, path, body);
    return callWithAgent(menuIngredientUnitWeight, body, a.fields, { path });
  });

  const menuIngredientDelete = requireContract("menu ingredient delete");
  server.registerTool("menu_ingredient_delete", { description: menuIngredientDelete.description, inputSchema: z.object({ ingredient_id: z.string().describe("Ingredient UUID"), reason: z.string().optional().describe("Required deletion reason"), confirm: z.boolean().optional().describe("Must be true to confirm deletion"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: DESTRUCTIVE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuIngredientDelete, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    const gateError = deleteGate(menuIngredientDelete, a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuIngredientDelete, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/ingredients/${a.ingredient_id}`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuIngredientDelete.method, path, body);
    return callWithAgent(menuIngredientDelete, body, a.fields, { path });
  });

  const menuWarehouseCategoryCreate = requireContract("menu warehouse category create");
  server.registerTool("menu_warehouse_category_create", { description: menuWarehouseCategoryCreate.description, inputSchema: z.object({ name: z.string().max(255).optional().describe("Warehouse category name (required)"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const nameError = requireNonEmpty(menuWarehouseCategoryCreate, "name", a.name);
    if (nameError) return nameError;
    const fieldsError = fieldsValidationError(menuWarehouseCategoryCreate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, ["name"]);
    if (a.dry_run) return dryRunResult(menuWarehouseCategoryCreate.method, menuWarehouseCategoryCreate.path, body);
    return callWithAgent(menuWarehouseCategoryCreate, body, a.fields);
  });

  const menuWarehouseCategoryUpdate = requireContract("menu warehouse category update");
  server.registerTool("menu_warehouse_category_update", { description: menuWarehouseCategoryUpdate.description, inputSchema: z.object({ category_id: z.string().describe("Warehouse category UUID"), name: z.string().max(255).optional().describe("New warehouse category name (required)"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuWarehouseCategoryUpdate, "category-id", a.category_id);
    if (idError) return idError;
    const nameError = requireNonEmpty(menuWarehouseCategoryUpdate, "name", a.name);
    if (nameError) return nameError;
    const fieldsError = fieldsValidationError(menuWarehouseCategoryUpdate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, ["name"]);
    const path = `/v1/agent/menu/warehouse-categories/${a.category_id}`;
    if (a.dry_run) return dryRunResult(menuWarehouseCategoryUpdate.method, path, body);
    return callWithAgent(menuWarehouseCategoryUpdate, body, a.fields, { path });
  });

  const menuWarehouseCategoryArchive = requireContract("menu warehouse category archive");
  server.registerTool("menu_warehouse_category_archive", { description: menuWarehouseCategoryArchive.description, inputSchema: z.object({ category_id: z.string().describe("Warehouse category UUID"), reason: z.string().optional().describe("Required archive reason"), confirm: z.boolean().optional().describe("Must be true to confirm archive"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuWarehouseCategoryArchive, "category-id", a.category_id);
    if (idError) return idError;
    const gateError = reasonConfirmGate(menuWarehouseCategoryArchive, "archive", a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuWarehouseCategoryArchive, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/warehouse-categories/${a.category_id}/archive`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuWarehouseCategoryArchive.method, path, body);
    return callWithAgent(menuWarehouseCategoryArchive, body, a.fields, { path });
  });

  const PURCHASE_UNIT_CREATE_KEYS = ["ingredient_id", "purchase_unit", "purchase_unit_label", "conversion_factor", "unit_cost", "is_default", "is_active", "notes"];
  const PURCHASE_UNIT_UPDATE_KEYS = ["purchase_unit", "purchase_unit_label", "conversion_factor", "unit_cost", "is_default", "is_active", "notes"];

  const menuPurchaseUnitCreate = requireContract("menu purchase unit create");
  server.registerTool("menu_purchase_unit_create", { description: menuPurchaseUnitCreate.description, inputSchema: z.object({
    ingredient_id: z.string().describe("Ingredient UUID"),
    purchase_unit: z.string().optional().describe("Purchase unit key (paquete, caja, docena, bulto)"),
    purchase_unit_label: z.string().optional().describe("Display label (e.g. 'Paquete x18', 'Caja x144')"),
    conversion_factor: z.union([z.number().positive(), z.string().min(1)]).optional().describe("Number of base units in 1 purchase unit (>0)"),
    unit_cost: z.union([z.number().min(0), z.string().min(1)]).nullable().optional().describe("Cost per purchase unit"),
    is_default: z.boolean().optional(),
    is_active: z.boolean().optional(),
    notes: z.string().nullable().optional(),
    fields: z.string().optional(),
    dry_run: z.boolean().optional(),
  }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuPurchaseUnitCreate, "ingredient-id", a.ingredient_id);
    if (idError) return idError;
    const unitError = requireNonEmpty(menuPurchaseUnitCreate, "purchase_unit", a.purchase_unit);
    if (unitError) return unitError;
    const labelError = requireNonEmpty(menuPurchaseUnitCreate, "purchase_unit_label", a.purchase_unit_label);
    if (labelError) return labelError;
    if (a.conversion_factor === undefined) return errorResult(menuPurchaseUnitCreate, "conversion_factor is required", "validation");
    const fieldsError = fieldsValidationError(menuPurchaseUnitCreate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, PURCHASE_UNIT_CREATE_KEYS);
    if (a.dry_run) return dryRunResult(menuPurchaseUnitCreate.method, menuPurchaseUnitCreate.path, body);
    return callWithAgent(menuPurchaseUnitCreate, body, a.fields);
  });

  const menuPurchaseUnitUpdate = requireContract("menu purchase unit update");
  server.registerTool("menu_purchase_unit_update", { description: menuPurchaseUnitUpdate.description, inputSchema: z.object({
    purchase_unit_id: z.string().describe("Purchase unit UUID"),
    purchase_unit: z.string().nullable().optional(),
    purchase_unit_label: z.string().nullable().optional(),
    conversion_factor: z.union([z.number().positive(), z.string().min(1)]).nullable().optional(),
    unit_cost: z.union([z.number().min(0), z.string().min(1)]).nullable().optional(),
    is_default: z.boolean().nullable().optional(),
    is_active: z.boolean().nullable().optional(),
    notes: z.string().nullable().optional(),
    fields: z.string().optional(),
    dry_run: z.boolean().optional(),
  }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuPurchaseUnitUpdate, "purchase-unit-id", a.purchase_unit_id);
    if (idError) return idError;
    const fieldsError = fieldsValidationError(menuPurchaseUnitUpdate, a.fields);
    if (fieldsError) return fieldsError;
    const body = pickDefined(a, PURCHASE_UNIT_UPDATE_KEYS);
    const path = `/v1/agent/menu/purchase-units/${a.purchase_unit_id}`;
    if (a.dry_run) return dryRunResult(menuPurchaseUnitUpdate.method, path, body);
    return callWithAgent(menuPurchaseUnitUpdate, body, a.fields, { path });
  });

  const menuPurchaseUnitDelete = requireContract("menu purchase unit delete");
  server.registerTool("menu_purchase_unit_delete", { description: menuPurchaseUnitDelete.description, inputSchema: z.object({ purchase_unit_id: z.string().describe("Purchase unit UUID"), reason: z.string().optional().describe("Required deletion reason"), confirm: z.boolean().optional().describe("Must be true to confirm deletion"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: DESTRUCTIVE_ANNOTATIONS }, async (a) => {
    const idError = validateUuidArg(menuPurchaseUnitDelete, "purchase-unit-id", a.purchase_unit_id);
    if (idError) return idError;
    const gateError = deleteGate(menuPurchaseUnitDelete, a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuPurchaseUnitDelete, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/purchase-units/${a.purchase_unit_id}`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuPurchaseUnitDelete.method, path, body);
    return callWithAgent(menuPurchaseUnitDelete, body, a.fields, { path });
  });

  const menuCategoryStationSet = requireContract("menu category station set");
  server.registerTool("menu_category_station_set", { description: menuCategoryStationSet.description, inputSchema: z.object({ category_id: z.string().describe("Menu category UUID"), station_id: z.string().describe("Kitchen station UUID"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: WRITE_ANNOTATIONS }, async (a) => {
    const categoryError = validateUuidArg(menuCategoryStationSet, "category-id", a.category_id);
    if (categoryError) return categoryError;
    const stationError = validateUuidArg(menuCategoryStationSet, "station-id", a.station_id);
    if (stationError) return stationError;
    const fieldsError = fieldsValidationError(menuCategoryStationSet, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/stations/categories/${a.category_id}`;
    const body = { station_id: a.station_id };
    if (a.dry_run) return dryRunResult(menuCategoryStationSet.method, path, body);
    return callWithAgent(menuCategoryStationSet, body, a.fields, { path });
  });

  const menuCategoryStationDelete = requireContract("menu category station delete");
  server.registerTool("menu_category_station_delete", { description: menuCategoryStationDelete.description, inputSchema: z.object({ category_id: z.string().describe("Menu category UUID"), reason: z.string().optional().describe("Required deletion reason"), confirm: z.boolean().optional().describe("Must be true to confirm deletion"), fields: z.string().optional(), dry_run: z.boolean().optional() }), annotations: DESTRUCTIVE_ANNOTATIONS }, async (a) => {
    const categoryError = validateUuidArg(menuCategoryStationDelete, "category-id", a.category_id);
    if (categoryError) return categoryError;
    const gateError = deleteGate(menuCategoryStationDelete, a);
    if (gateError) return gateError;
    const fieldsError = fieldsValidationError(menuCategoryStationDelete, a.fields);
    if (fieldsError) return fieldsError;
    const path = `/v1/agent/menu/stations/categories/${a.category_id}`;
    const body = { reason: (a.reason ?? "").trim() };
    if (a.dry_run) return dryRunResult(menuCategoryStationDelete.method, path, body);
    return callWithAgent(menuCategoryStationDelete, body, a.fields, { path });
  });

  server.registerTool("waro_schema", { description: "Introspect Waro API contracts — list all tools/contracts or detail one.", inputSchema: z.object({ command: z.string().optional().describe("e.g. sales list") }) }, async (a) => {
    if (a.command) { const c = contractFor(a.command); if (!c) throw new Error(`unknown command ${a.command}`); return { content: [{ type: "text" as const, text: JSON.stringify(c, null, 2) }] }; }
    return { content: [{ type: "text" as const, text: JSON.stringify(CONTRACTS.map((c) => ({ command: c.command, path: c.path, scope: c.scope, description: c.description })), null, 2) }] };
  });

  return server;
}
