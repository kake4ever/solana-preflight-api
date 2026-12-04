import { test } from "node:test";
import assert from "node:assert/strict";
import { createRpc } from "../src/rpc.js";

test("falls back to the next RPC URL when a node refuses a method", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(url);
    if (url === "https://a.example") return { ok: false, status: 403, json: async () => ({}) };
    if (url === "https://b.example") return { ok: true, json: async () => ({ error: { code: -32602, message: "Request blocked" } }) };
    return { ok: true, json: async () => ({ result: { value: [{ address: "x", amount: "1" }] } }) };
  };
  const rpc = createRpc("https://a.example, https://b.example,https://c.example", { fetchImpl });
  const out = await rpc.getTokenLargestAccounts("mint");
  assert.equal(out.value.length, 1);
  assert.deepEqual(seen, ["https://a.example", "https://b.example", "https://c.example"]);
});

test("throws the last error when every node fails", async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
  const rpc = createRpc("https://a.example,https://b.example", { fetchImpl });
  await assert.rejects(() => rpc.getAccountInfo("x"), /429/);
});
