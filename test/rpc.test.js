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

test("getTransaction asks for versioned (v0 and v1) transactions", async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, json: async () => ({ result: { version: 1, slot: 1, transaction: { message: { accountKeys: [] } }, meta: {} } }) };
  };
  const rpc = createRpc("https://a.example", { fetchImpl });
  const tx = await rpc.getTransaction("sig");
  assert.equal(sent.params[1].maxSupportedTransactionVersion, 1);
  assert.equal(tx.version, 1);
});

test("getTransaction tries the next node when one answers null", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url === "https://a.example") return { ok: true, json: async () => ({ result: null }) };
    return { ok: true, json: async () => ({ result: { slot: 7, transaction: { message: { accountKeys: [] } }, meta: {} } }) };
  };
  const rpc = createRpc("https://a.example,https://b.example", { fetchImpl });
  const tx = await rpc.getTransaction("sig");
  assert.equal(tx.slot, 7);
  assert.deepEqual(seen, ["https://a.example", "https://b.example"]);
});

test("getTransaction returns null when every node says not found", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ result: null }) });
  const rpc = createRpc("https://a.example,https://b.example", { fetchImpl });
  assert.equal(await rpc.getTransaction("sig"), null);
});

test("an empty answer from other methods is returned as is", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: true, json: async () => ({ result: { value: null } }) };
  };
  const rpc = createRpc("https://a.example,https://b.example", { fetchImpl });
  const out = await rpc.getAccountInfo("x");
  assert.equal(out.value, null);
  assert.equal(seen.length, 1);
});
