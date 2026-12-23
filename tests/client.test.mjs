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
