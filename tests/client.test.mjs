import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { WaroClient } from "../build/client.js";

async function withApi(handler, callback) {
  const api = http.createServer(handler);
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const { port } = api.address();
  try {
    await callback(new WaroClient({ apiUrl: `http://127.0.0.1:${port}`, apiKey: "test-key" }));
  } finally {
    await new Promise((resolve) => api.close(resolve));
  }
}

test("client formats FastAPI 422 detail arrays readably", async () => {
  await withApi((req, res) => {
    res.writeHead(422, { "content-type": "application/json" });
    res.end(JSON.stringify({
      detail: [
        { loc: ["body", "ranges"], msg: "Input should be a valid list", type: "list_type" },
        { loc: ["body", "compareTo"], msg: "Field required", type: "missing" },
      ],
    }));
  }, async (client) => {
    await assert.rejects(
      () => client.post("/v1/sales/metrics", {}),
      (err) => {
        assert.match(err.message, /Invalid request: body\.ranges: Input should be a valid list; body\.compareTo: Field required/);
        assert.equal(err.message.includes("[object Object]"), false);
        return true;
      }
    );
  });
});

test("client formats object detail and preserves status mappings", async () => {
  await withApi((req, res) => {
    if (req.url === "/obj") {
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: { message: "custom validation" } }));
    } else if (req.url === "/unauth") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "nope" }));
    } else {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    }
  }, async (client) => {
    await assert.rejects(() => client.post("/obj", {}), /Invalid request: custom validation/);
    await assert.rejects(() => client.post("/unauth", {}), /Invalid API key/);
    await assert.rejects(() => client.get("/missing"), /Resource not found/);
  });
});

test("client maps 403, 429 and 5xx errors", async () => {
  await withApi((req, res) => {
    if (req.url === "/forbidden") {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "missing orders:read" }));
    } else if (req.url === "/rate") {
      res.writeHead(429, { "content-type": "application/json" });
      res.end("{}");
    } else {
      res.writeHead(503, { "content-type": "application/json" });
      res.end("{}");
    }
  }, async (client) => {
    await assert.rejects(() => client.post("/forbidden", {}), /Insufficient scope: missing orders:read/);
    await assert.rejects(() => client.post("/rate", {}), /Rate limit exceeded/);
    await assert.rejects(() => client.get("/boom"), /Server error \(503\)/);
  });
});

test("client forwards PUT and DELETE with JSON body", async () => {
  const seen = [];
  await withApi((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString("utf-8") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, data: {} }));
    });
  }, async (client) => {
    await client.put("/v1/agent/menu/products/1", { name: "Pizza" });
    await client.delete("/v1/agent/menu/products/1", { reason: "cleanup" });
    assert.deepEqual(seen, [
      { method: "PUT", url: "/v1/agent/menu/products/1", body: '{"name":"Pizza"}' },
      { method: "DELETE", url: "/v1/agent/menu/products/1", body: '{"reason":"cleanup"}' },
    ]);
  });
});

test("client maps 409 dependents, 429 quota and 403 scope readably", async () => {
  await withApi((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/conflict") {
      res.writeHead(409);
      res.end(JSON.stringify({ detail: { code: "category_has_dependents", counts: { products: 3 }, message: "La categoría tiene productos asociados." } }));
    } else if (req.url === "/quota") {
      res.writeHead(429);
      res.end(JSON.stringify({ error: true, message: "Límite del plan alcanzado", details: { code: "quota_exceeded", resource: "menu_products" } }));
    } else {
      res.writeHead(403);
      res.end(JSON.stringify({ error: true, message: "API key no tiene el permiso requerido: menu:write" }));
    }
  }, async (client) => {
    await assert.rejects(
      () => client.delete("/conflict", { reason: "x" }),
      /Conflict: La categoría tiene productos asociados\. \(products: 3\)/
    );
    await assert.rejects(
      () => client.post("/quota", {}),
      /Plan quota exceeded: Límite del plan alcanzado \(menu_products\)/
    );
    await assert.rejects(
      () => client.post("/scope", {}),
      /Insufficient scope: API key no tiene el permiso requerido: menu:write/
    );
  });
});
