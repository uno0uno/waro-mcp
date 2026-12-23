# waro-mcp

MCP server for Waro Colombia — replacement for `waro-cli` for LLMs/agents. Reuses Waro API endpoints (`api-warolabs`/`api-warocol.com`) and contracts (`contract.rs`).

## Install

```bash
npm install
npm run build
```

## Run (stdio)

```bash
node build/index.js
# or
npm start
```

## Inspector

```bash
npx @modelcontextprotocol/inspector node build/index.js
```

## Run (HTTP — remote for LLMs, multitenant)

```bash
# Per-request: el cliente manda su waro_sk, no necesitas WARO_API_KEY en env
MCP_PORT=8090 MCP_PATH=/mcp node build/http.js
# health (sin auth)
curl http://127.0.0.1:8090/health
# MCP con tenant del cliente
curl -H "Authorization: Bearer waro_sk_TU_KEY" -H "Accept: application/json, text/event-stream" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}' \
  http://127.0.0.1:8090/mcp
# Fallback legacy single-tenant (si no mandas waro_sk, usa env)
WARO_API_KEY=waro_sk_xxx MCP_PORT=8090 node build/http.js
```

Docker (hostinger — sin MCP_AUTH_TOKEN requerido):

```bash
docker compose up -d --build
# nginx: deploy/nginx-mcp.conf -> mcp.warolabs.com -> 127.0.0.1:8090 (CloudFront + origin-guard)
# Opcional legacy: MCP_AUTH_TOKEN=secret solo si quieres auth extra además de waro_sk
```

## MCP config (OpenCode / Claude Desktop)

Stdio (local):

```json
{
  "mcpServers": {
    "waro-mcp": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/waro-mcp/build/index.js"],
      "env": { "WARO_API_KEY": "waro_sk_xxx", "WARO_API_URL": "https://api.warocol.com" }
    }
  }
}
```

Remote (HTTP — multitenant, el cliente usa su propia waro_sk):

```json
{
  "mcpServers": {
    "waro-mcp": {
      "type": "http",
      "url": "https://mcp.warolabs.com/mcp",
      "headers": { "Authorization": "Bearer waro_sk_TU_KEY" }
    }
  }
}
```

Legacy (MCP_AUTH_TOKEN solo si el servidor lo exige, no es el waro_sk):
`Authorization: Bearer $MCP_AUTH_TOKEN` — deprecated, usa `waro_sk`.

Default `WARO_API_URL` is `https://api.warocol.com` — override via `WARO_API_URL` env or profile `api_url` in `~/.waro/config.toml`. Supports `WARO_PROFILE` (same as `waro-cli/src/config.rs:28`).

## Tools (81)

Base: `waro_ping`, `waro_schema`, `sales_list|metrics|detail`, `customers_list|detail|orders|metrics`, `menu_products|recipes|modifiers`, `inventory_stock|movements`, `purchases_direct`, `suppliers_list`, `restaurant_profile`, `menu_public`, `product_detail`, `analytics_menu|food_cost|alerts|data_quality|cohort|waros|rfm|churn_risk`, `financial_products`, `waros_estimate|balances|customer_summary|customer_history`, `queries_schema|run`, `metrics_overview`.

Menu list filters (`menu:read` scope, agent GET endpoints):
- `menu_products`: `page`, `limit`, `search`, `category_id`, `is_available`, `is_resale`, `is_combo`, `station_id`, `is_available_online`, `is_available_table_qr`, `has_recipe`, `include_all_types`, `sort` (`created_at_desc|created_at_asc|name_asc|name_desc|price_asc|price_desc|margin_asc|margin_desc`).
- `menu_modifiers`: `page`, `limit`, `search`, `product_id`, `is_required`, `estado` (`activo|archivado|todos`).
- `menu_recipes`: `page`, `limit`, `search`, `is_active`, `include_ingredients`.

Agent menu reads (`menu:read` scope): `menu_categories_list`, `menu_check_name`, `menu_category_delete_impact`, `menu_product_get`, `menu_product_stats`, `menu_modifier_group_get`, `menu_modifier_group_stats`, `menu_recipe_base_get`.

Agent menu writes (`menu:write` scope): `menu_product_create|update|delete`, `menu_category_create|update|delete`, `menu_modifier_group_create|update|delete`, `menu_recipe_base_create|update|delete`.

Support catalog reads (`menu:read` / `warehouse:read` scopes, agent GET endpoints):
- `menu_stations_list`, `menu_category_station_list`, `menu_tax_config_get`, `menu_ingredients_list` (`page`, `limit`, `search`, `category`, `type`, `is_resale`, `show_archived`, `unit`), `menu_ingredient_get`, `menu_ingredient_match` (`name`, `threshold`), `menu_ingredient_variants` use `menu:read` (per merged API; ingredient reads reject `warehouse:read`).
- `menu_warehouse_categories_list` (`search`, `limit`, `include_archived`), `menu_purchase_units_by_ingredient` (`active_only`), `menu_incomplete_resale_list` use `warehouse:read` (the API also accepts `menu:read` for these three).

Product image and resale conversion writes (`menu:write` scope):
- `menu_product_set_image`: accepts only `source_url` (public https URL); rejects `data:` URIs/base64 with a validation error before any API call; calls `POST /v1/agent/menu/products/upload-image` and returns the permanent R2 URL in `data.url` / `rows[0].url`.
- `menu_product_convert_to_resale`: the API has no single agent conversion endpoint, so the tool composes `POST /v1/agent/menu/ingredients` (`warehouse:write` scope + ABASTECIMIENTO plan) then `PUT /v1/agent/menu/products/{product_id}` (`menu:write`). It first reads the product to reuse its name/category and enforce the conversion guardrails (not already resale, not combo/open-priced, no recipe/ingredients/modifier groups). `dry_run:true` returns `{dry_run:true, method, path, body, calls, requires_scopes}` without calling the API; `calls` lists both writes. If the product update fails, it attempts to roll back the created ingredient with `DELETE /v1/agent/menu/ingredients/{id}` + `reason`; if cleanup also fails, the error reports the orphan ingredient id.

Warehouse CRUD and category-station writes (`warehouse:write` scope; the API additionally enforces an ABASTECIMIENTO-capable plan):
- Ingredient tools: `menu_ingredient_create` (`POST /v1/agent/menu/ingredients`; `name` + `unit` required, optional `type`, `category`, `warehouse_category_id`, `costo_unitario`, `parent_id`, `is_resale`, `unit_weight_gr`, `unit_weight_unit`, `purchase_units`), `menu_ingredient_update` (`PATCH /v1/agent/menu/ingredients/{ingredient_id}`; partial, no `type` in the API schema, `parent_id:""` clears the parent), `menu_ingredient_archive` (`PATCH .../archive`), `menu_ingredient_restore` (`PATCH .../restore`), `menu_ingredient_unit_weight` (`PATCH .../unit-weight`; `unit_weight_gr` number >= 0 or null), `menu_ingredient_delete` (`DELETE /v1/agent/menu/ingredients/{ingredient_id}`).
- Warehouse category tools: `menu_warehouse_category_create` (`POST /v1/agent/menu/warehouse-categories`; `name`), `menu_warehouse_category_update` (`PATCH .../{category_id}`; `name`), `menu_warehouse_category_archive` (`PATCH .../archive`).
- Purchase unit tools: `menu_purchase_unit_create` (`POST /v1/agent/menu/purchase-units`; `ingredient_id`, `purchase_unit`, `purchase_unit_label`, `conversion_factor` required; `unit_cost`, `is_default`, `is_active`, `notes` optional), `menu_purchase_unit_update` (`PUT .../{purchase_unit_id}`), `menu_purchase_unit_delete` (`DELETE .../{purchase_unit_id}`).
- Category-station tools: `menu_category_station_set` (`POST /v1/agent/menu/stations/categories/{category_id}`; `station_id`), `menu_category_station_delete` (`DELETE /v1/agent/menu/stations/categories/{category_id}`; requires `reason` + `confirm:true`). The backend POST also accepts `station_id:null` to clear, but MCP exposes only the audited DELETE for removal.

All tools return `waro.agent.v1` envelope; errors set `isError:true`. `suppliers_list` strips `access_token` and masks phones. Customer tools keep their existing output by default; pass `include_contact:false` to mask customer phones.

Menu CRUD writes require a `menu:write` key (a read-only token gets a readable 403 `Insufficient scope` envelope; 409 dependents, 429 plan quota and 422 validation are also mapped readably). Deletes require `reason` + `confirm:true` (validated before any API call; `waro.agent.v1` validation error otherwise). Create/update accept `dry_run:true` to return `{dry_run:true, method, path, body}` without calling the API. `menu_product_set_image` and `menu_product_convert_to_resale` also support `dry_run:true`; the conversion additionally requires a token with both `menu:write` and `warehouse:write` scopes. Tool annotations set `readOnlyHint:false` on every write and `destructiveHint:true` on deletes; deletes only send `{reason}` to the API (`confirm` is an MCP safety gate).

Warehouse writes require `warehouse:write` (403/409/422/quota mapped readably; the backend enforces the plan). Archive/restore/delete require `reason` + `confirm:true` before any API call and send only `{reason}`; all 14 warehouse writes support `dry_run:true`; deletes (`menu_ingredient_delete`, `menu_purchase_unit_delete`, `menu_category_station_delete`) carry `destructiveHint:true`, the rest `destructiveHint:false`.

## Publish

```bash
npm publish --access public
```

## Roadmap

- Batch 1: scaffold + stdio
- Batch 2: tools/list contracts
- Batch 3: tools/call + auth + agent-json (this)
- Batch 4: agent menu CRUD (read extras + writes with dry_run / confirm gates)
