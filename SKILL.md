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

## Tools (35)

- `waro_ping`, `waro_schema`, `sales_list|metrics|detail`, `customers_list|detail|orders|metrics`, `menu_products|recipes|modifiers`, `inventory_stock|movements`, `purchases_direct`, `suppliers_list`, `restaurant_profile`, `menu_public`, `product_detail`, `analytics_*` (8), `financial_products`, `waros_estimate|balances|customer_summary|customer_history`, `queries_schema|run`, `metrics_overview`

## Sanitization

- `suppliers_list` never returns `access_token` (recursive strip) and masks phones.
- Customer tools preserve legacy output by default; pass `include_contact: false` to mask customer phones.

## Examples (via MCP)

- sales list: `sales_list {limit:20, fields:"id,status,totalAmount"}`
- inventory stock: `inventory_stock {limit:20, status_filter:"low", fields:"ingredient_name,current_stock,status"}`
- menu: `menu_public {category_id:"<uuid>"}`, `product_detail {product_id:"<uuid>"}`
- queries: `queries_run {spec:'{"dataset":"sales_items","measures":["revenue"],"dimensions":["product"],"limit":5}'}`
