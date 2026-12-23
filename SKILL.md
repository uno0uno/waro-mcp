# Waro MCP — Agent Skill Guide

Replaces `waro-cli/SKILL.md` for MCP hosts.

## Setup (MCP host)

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

Default `WARO_API_URL=https://api.warocol.com` — override via `WARO_API_URL` env or `api_url` in `~/.waro/config.toml` profiles. Or use `WARO_PROFILE`.

## Invariants

- All tools return `waro.agent.v1` envelope: `{ok, command, method, path, scope, rows, data, pagination}`
- Errors return `{ok:false, error:{message,kind}}` with `isError:true`
- Use `fields` param to reduce context (comma-separated, validated vs contract)
- `waro_schema` is source of truth for contracts: call `waro_schema` then `waro_schema {command:"sales list"}`
- Timezone default `America/Bogota`
- Never log `WARO_API_KEY` (client uses Bearer, never echoed)

## Tools (81)

- `waro_ping`, `waro_schema`, `sales_list|metrics|detail`, `customers_list|detail|orders|metrics`, `menu_products|recipes|modifiers`, `inventory_stock|movements`, `purchases_direct`, `suppliers_list`, `restaurant_profile`, `menu_public`, `product_detail`, `analytics_*` (8), `financial_products`, `waros_estimate|balances|customer_summary|customer_history`, `queries_schema|run`, `metrics_overview`
- Menu list filters (`menu:read`): `menu_products` (`search`, `category_id`, `is_available`, `is_resale`, `is_combo`, `station_id`, `is_available_online`, `is_available_table_qr`, `has_recipe`, `include_all_types`, `sort`), `menu_modifiers` (`search`, `product_id`, `is_required`, `estado`), `menu_recipes` (`search`, `is_active`, `include_ingredients`); all paginate with `page`/`limit`
- Agent menu reads (`menu:read`): `menu_categories_list`, `menu_check_name`, `menu_category_delete_impact`, `menu_product_get`, `menu_product_stats`, `menu_modifier_group_get`, `menu_modifier_group_stats`, `menu_recipe_base_get`
- Agent menu writes (`menu:write`): `menu_product_create|update|delete`, `menu_category_create|update|delete`, `menu_modifier_group_create|update|delete`, `menu_recipe_base_create|update|delete`
- Support catalog reads: `menu_stations_list`, `menu_category_station_list`, `menu_tax_config_get`, `menu_ingredients_list` (`page`, `limit`, `search`, `category`, `type`, `is_resale`, `show_archived`, `unit`), `menu_ingredient_get`, `menu_ingredient_match` (`name`, `threshold`), `menu_ingredient_variants` (`menu:read`); `menu_warehouse_categories_list` (`search`, `limit`, `include_archived`), `menu_purchase_units_by_ingredient` (`active_only`), `menu_incomplete_resale_list` (`warehouse:read`)
- Product image and resale writes (`menu:write`): `menu_product_set_image` (`source_url` only; rejects `data:`/base64; returns permanent R2 `url`), `menu_product_convert_to_resale` (composes `POST /v1/agent/menu/ingredients` + `PUT /v1/agent/menu/products/{product_id}`; needs `warehouse:write` + `menu:write`; `dry_run` lists both calls; rolls back created ingredient on update failure)
- Warehouse CRUD writes (`warehouse:write`; API also enforces an ABASTECIMIENTO plan): `menu_ingredient_create|update|archive|restore|unit_weight|delete`, `menu_warehouse_category_create|update|archive`, `menu_purchase_unit_create|update|delete`, `menu_category_station_set|delete`

## Menu CRUD safety

- Reads use `menu:read`; writes (`create`/`update`/`delete`) require a `menu:write` token. A read-only token gets a `403` `waro.agent.v1` envelope (`Insufficient scope: ...`), not a crash.
- Deletes require `reason` (non-empty string) **and** `confirm: true`. Missing either returns `{ok:false, error:{kind:"validation"}}` with `isError:true` and makes no API call. Only `reason` is sent as the DELETE body.
- `create`/`update` accept `dry_run: true` and return `{dry_run:true, method, path, body}` without calling the API (the planned API body is included).
- Annotations: all writes declare `readOnlyHint:false`; deletes also declare `destructiveHint:true`.
- API errors are mapped readably: 403 scope, 409 dependents (`Conflict: ... (products: N)`), 429 plan quota (`Plan quota exceeded: ...`), 422 validation (`Invalid request: ...`).

## Warehouse CRUD safety

- Warehouse writes require `warehouse:write` (backend also checks the ABASTECIMIENTO plan); a read-only/wrong-scope token gets the backend 403 mapped to a readable `Insufficient scope` envelope. 409 conflicts, 422 validation and 429 quota are mapped readably too.
- Archive/restore/delete (`menu_ingredient_archive|restore|delete`, `menu_warehouse_category_archive`, `menu_purchase_unit_delete`, `menu_category_station_delete`) require `reason` (non-empty string) **and** `confirm: true` before any API call; only `{reason}` is sent. All 14 warehouse writes support `dry_run:true` and return `{dry_run:true, method, path, body}` without calling the API.
- Annotations: all warehouse writes declare `readOnlyHint:false`; deletes declare `destructiveHint:true`, archive/restore/other writes `destructiveHint:false`. `menu_category_station_delete` uses `DELETE /v1/agent/menu/stations/categories/{category_id}` (audited `reason`); `menu_category_station_set` uses `POST` with `station_id`.

## Sanitization

- `suppliers_list` never returns `access_token` (recursive strip) and masks phones.
- Customer tools preserve legacy output by default; pass `include_contact: false` to mask customer phones.

## Examples (via MCP)

- sales list: `sales_list {limit:20, fields:"id,status,totalAmount"}`
- inventory stock: `inventory_stock {limit:20, status_filter:"low", fields:"ingredient_name,current_stock,status"}`
- menu: `menu_public {category_id:"<uuid>"}`, `product_detail {product_id:"<uuid>"}`, `menu_products {search:"pizza", is_resale:false, sort:"price_desc"}`, `menu_product_get {product_id:"<uuid>"}`, `menu_product_stats {}`, `menu_modifier_group_stats {}`, `menu_recipe_base_get {recipe_base_id:"<uuid>"}`
- menu CRUD: `menu_categories_list {search:"Bebidas"}`, `menu_check_name {entity:"products", name:"Pizza"}`, `menu_product_create {name:"Pizza", price:12000, category_id:"<uuid>", dry_run:true}`, `menu_product_delete {product_id:"<uuid>", reason:"descontinuado", confirm:true}`
- support catalogs: `menu_stations_list {}`, `menu_ingredients_list {search:"queso", type:"food", is_resale:true}`, `menu_ingredient_match {name:"Queso"}`, `menu_incomplete_resale_list {}`, `menu_product_set_image {source_url:"https://cdn.example.com/img.png", dry_run:true}`, `menu_product_convert_to_resale {product_id:"<uuid>", resale_unit_weight_gr:500, resale_unit_weight_unit:"gr", resale_ingredient_type:"food", dry_run:true}`
- warehouse CRUD: `menu_ingredient_create {name:"Queso", unit:"kg", type:"food", dry_run:true}`, `menu_ingredient_update {ingredient_id:"<uuid>", unit_weight_gr:500, dry_run:true}`, `menu_ingredient_archive {ingredient_id:"<uuid>", reason:"descontinuado", confirm:true}`, `menu_warehouse_category_create {name:"Lacteos", dry_run:true}`, `menu_purchase_unit_create {ingredient_id:"<uuid>", purchase_unit:"caja", purchase_unit_label:"Caja x12", conversion_factor:12, dry_run:true}`, `menu_category_station_set {category_id:"<uuid>", station_id:"<uuid>"}`, `menu_category_station_delete {category_id:"<uuid>", reason:"reorganizacion", confirm:true}`
- queries: `queries_run {spec:'{"dataset":"sales_items","measures":["revenue"],"dimensions":["product"],"limit":5}'}`
