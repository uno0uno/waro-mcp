import type { CommandContract } from "./contracts.js";

export interface AgentJsonOptions {
  includeContact?: boolean;
}

export function toAgentJson(contract: CommandContract, value: unknown, fields?: string, options: AgentJsonOptions = {}) {
  const parsedFields = fields?.split(",").map((s) => s.trim()).filter(Boolean);
  const appliedFields = parsedFields && parsedFields.length ? parsedFields : undefined;
  const safeValue = sanitizeResponse(contract, value, options);
  const rawRows = rowsForContract(safeValue, contract);
  const rows = appliedFields ? rawRows.map((row) => pickFields(row, appliedFields)) : rawRows;
  const rawData = dataForContract(safeValue, contract);
  const data = appliedFields ? filterData(rawData, contract.shape, appliedFields) : rawData;
  const pagination = paginationForContract(safeValue, contract);
  return {
    schema_version: "waro.agent.v1",
    ok: true,
    command: contract.command,
    method: contract.method,
    path: contract.path,
    scope: contract.scope,
    paginates: contract.paginates,
    row_path: contract.rowPath,
    rows,
    data,
    pagination,
    available_fields: contract.fields,
    applied_fields: appliedFields ?? null,
  };
}

function sanitizeResponse(contract: CommandContract, value: unknown, options: AgentJsonOptions): unknown {
  if (contract.command === "suppliers list") {
    return sanitizeValue(value, { stripAccessToken: true, maskPhones: true });
  }
  // Legacy compatibility: omitted includeContact keeps current customer output; explicit false masks phones.
  if (options.includeContact === false && isCustomerContactContract(contract)) {
    return sanitizeValue(value, { stripAccessToken: false, maskPhones: true });
  }
  return value;
}

function isCustomerContactContract(contract: CommandContract): boolean {
  return contract.command.startsWith("customers ") || contract.command === "analytics churn-risk" || contract.command === "analytics waros";
}

function isAccessTokenKey(key: string): boolean {
  return key.toLowerCase().replace(/[_-]/g, "") === "accesstoken";
}

function isPhoneKey(key: string): boolean {
  return ["phone", "phone_number", "phonenumber", "mobile", "whatsapp"].includes(key.toLowerCase());
}

function maskPhone(value: unknown): unknown {
  if (typeof value === "number") value = String(value);
  if (typeof value !== "string") return value;
  if (value.trim() === "") return value;
  return value.length <= 4 ? "****" : `***${value.slice(-4)}`;
}

function sanitizeValue(value: unknown, rules: { stripAccessToken: boolean; maskPhones: boolean }): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, rules));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (rules.stripAccessToken && isAccessTokenKey(key)) continue;
    if (rules.maskPhones && isPhoneKey(key) && (typeof child === "string" || typeof child === "number")) {
      out[key] = maskPhone(child);
    } else {
      out[key] = sanitizeValue(child, rules);
    }
  }
  return out;
}

export function toAgentError(command: string, message: string, kind: string) {
  return { schema_version: "waro.agent.v1", ok: false, command, error: { message, kind } };
}

export function errorKind(message: string): string {
  if (/WARO_API_KEY|config file|profile|HOME/.test(message)) return "config";
  if (/unknown field|not allowed|must be|required|Invalid|UUID|YYYY-MM-DD/.test(message)) return "validation";
  if (/HTTP|API|Cannot reach|Network|request|response|Resource not found|Insufficient scope|Rate limit|Server error|Conflict|quota|Quota/.test(message)) return "api";
  return "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickFields(value: unknown, fields: string[]): unknown {
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of fields) {
    if (Object.prototype.hasOwnProperty.call(value, key)) out[key] = value[key];
  }
  return out;
}

function filterData(data: unknown, shape: CommandContract["shape"], fields: string[]): unknown {
  if (data === null || data === undefined) return data;
  if (shape === "data_object" || shape === "top_level_object") return pickFields(data, fields);
  if (shape === "nested_rows") return filterNested(data, fields);
  return data;
}

// Keeps container keys (e.g. data.menu_items) while trimming field objects inside them.
// Top-level scalar metadata (e.g. data-quality score, alerts total) is preserved.
function filterNested(value: unknown, fields: string[], depth = 0): unknown {
  if (Array.isArray(value)) return value.map((item) => pickFields(item, fields));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (fields.includes(key)) out[key] = child;
    else if (Array.isArray(child)) out[key] = child.map((item) => pickFields(item, fields));
    else if (isRecord(child)) out[key] = filterNested(child, fields, depth + 1);
    else if (depth === 0) out[key] = child;
  }
  return out;
}

function rowsForContract(value: unknown, contract: CommandContract): unknown[] {
  const v = value as Record<string, unknown>;
  switch (contract.shape) {
    case "data_rows": return Array.isArray(v["data"]) ? (v["data"] as unknown[]) : [];
    case "data_object": { const d = v["data"] as Record<string, unknown>; return d ? [d] : []; }
    case "nested_rows": {
      let cur: unknown = v;
      for (const part of contract.rowPath.split(".")) cur = (cur as Record<string, unknown>)?.[part];
      return Array.isArray(cur) ? (cur as unknown[]) : [];
    }
    case "top_level_rows": return Array.isArray(v[contract.rowPath]) ? (v[contract.rowPath] as unknown[]) : [];
    case "top_level_object": return [v];
    case "balances_map": {
      const b = v["balances"] as Record<string, unknown>;
      if (!b) return [];
      return Object.entries(b).map(([k, val]) => ({ profile_id: k, balance: val }));
    }
    case "query_rows": {
      const d = v["data"] as Record<string, unknown> | undefined;
      return Array.isArray(d?.["rows"]) ? (d["rows"] as unknown[]) : [];
    }
    default: return [];
  }
}

function dataForContract(value: unknown, contract: CommandContract): unknown {
  const v = value as Record<string, unknown>;
  switch (contract.shape) {
    case "data_rows": return null;
    case "data_object": case "nested_rows": return v["data"] ?? null;
    case "top_level_rows": { const out: Record<string, unknown> = {}; for (const k of contract.topLevelKeys) if (k !== contract.rowPath && k in v) out[k] = v[k]; return out; }
    case "top_level_object": case "balances_map": return v;
    case "query_rows": {
      const d = v["data"] as Record<string, unknown> | undefined;
      if (!d) return null;
      return { columns: d["columns"], meta: d["meta"] };
    }
    default: return null;
  }
}

function paginationForContract(value: unknown, contract: CommandContract): unknown {
  if (!contract.paginates) return null;
  const v = value as Record<string, unknown>;
  if (v["pagination"]) return v["pagination"];
  const p: Record<string, unknown> = {};
  for (const k of ["limit","offset","total","total_count","hasMore"]) if (k in v) p[k] = v[k];
  if (Object.keys(p).length) return p;
  // Agent endpoints return pagination only inside meta: {tenantId, tokenId, total, page, limit}.
  const meta = v["meta"];
  if (isRecord(meta) && "total" in meta && "page" in meta && "limit" in meta) {
    const total = Number(meta["total"]);
    const page = Number(meta["page"]);
    const limit = Number(meta["limit"]);
    if ([total, page, limit].every(Number.isFinite)) {
      return { limit, page, total, hasMore: page * limit < total };
    }
  }
  return null;
}
