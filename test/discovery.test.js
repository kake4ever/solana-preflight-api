// Discovery and agent-facing features: Bazaar resource metadata, unpaid 402 body,
// optional Base payment option, icon, remote MCP server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { addr, fakeRpc, mintAccount } from "./helpers.js";

const PAY_TO = addr();
const PAY_TO_BASE = "0x" + "ab".repeat(20);
const FEE_PAYER = addr();

function facilitator() {
  return {
    async getSupported() {
      return {
        kinds: [
          { x402Version: 2, scheme: "exact", network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", extra: { feePayer: FEE_PAYER } },
          { x402Version: 2, scheme: "exact", network: "eip155:84532" },
        ],
        extensions: ["bazaar"],
        signers: {},
      };
    },
    async verify() {
      return { isValid: false, invalidReason: "not_used" };
    },
    async settle() {
      return { success: false };
    },
  };
}

async function withApp(app, fn) {
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${srv.address().port}`);
  } finally {
    srv.close();
  }
}

const decode = (h) => JSON.parse(Buffer.from(h, "base64").toString("utf8"));

test("402 carries Bazaar resource metadata and a helpful unpaid body", async () => {
  const app = createApp(loadConfig({ PAY_TO, PUBLIC_BASE_URL: "https://preflight.example" }), { rpc: fakeRpc(), facilitatorClient: facilitator() });
  await withApp(app, async (base) => {
    const r = await fetch(`${base}/v1/token/${addr()}/check`);
    assert.equal(r.status, 402);
    const pr = decode(r.headers.get("payment-required"));
    assert.equal(pr.resource.serviceName, "Solana Preflight");
    assert.ok(pr.resource.tags.includes("solana"));
    assert.equal(pr.resource.iconUrl, "https://preflight.example/icon.png");
    assert.equal(pr.accepts.length, 1, "Base is off unless PAY_TO_BASE is set");
    const body = await r.json();
    assert.equal(body.error, "payment_required");
    assert.match(body.freeRoutes.verdict, /\/agent\/token\/\{mint\}\/verdict$/);
  });
});

test("PAY_TO_BASE adds a USDC-on-Base option next to Solana", async () => {
  assert.throws(() => loadConfig({ PAY_TO, PAY_TO_BASE: "0x123" }), /PAY_TO_BASE/);
  const app = createApp(loadConfig({ PAY_TO, PAY_TO_BASE }), { rpc: fakeRpc(), facilitatorClient: facilitator() });
  await withApp(app, async (base) => {
    const pr = decode((await fetch(`${base}/v1/tx/${"1".repeat(88)}/explain`)).headers.get("payment-required"));
    assert.deepEqual(
      pr.accepts.map((a) => a.network),
      ["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "eip155:84532"],
    );
    const evm = pr.accepts[1];
    assert.equal(evm.payTo.toLowerCase(), PAY_TO_BASE);
    assert.equal(evm.amount, "20000"); // $0.02, USDC has 6 decimals on Base too
    const info = await (await fetch(`${base}/`)).json();
    assert.equal(info.payment.options.length, 2);
  });
});

test("contact email appears in OpenAPI only when set", async () => {
  const without = createApp(loadConfig({ DEV_FREE: "1" }), { rpc: fakeRpc() });
  await withApp(without, async (base) => {
    const spec = await (await fetch(`${base}/openapi.json`)).json();
    assert.equal(spec.info.contact, undefined);
    assert.match(spec.info["x-agentcash-guidance"].llmsTxtUrl, /\/llms\.txt$/);
  });
  const withEmail = createApp(loadConfig({ DEV_FREE: "1", CONTACT_EMAIL: "support@example.com" }), { rpc: fakeRpc() });
  await withApp(withEmail, async (base) => {
    const spec = await (await fetch(`${base}/openapi.json`)).json();
    assert.equal(spec.info.contact.email, "support@example.com");
  });
});

test("icon is served as PNG", async () => {
  const app = createApp(loadConfig({ DEV_FREE: "1" }), { rpc: fakeRpc() });
  await withApp(app, async (base) => {
    const r = await fetch(`${base}/icon.png`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /image\/png/);
  });
});

async function rpcCall(base, method, params, id = 1) {
  const r = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  assert.equal(r.status, 200);
  return r.json();
}

test("remote MCP server lists free tools and runs token_verdict", async () => {
  const mint = addr();
  const app = createApp(loadConfig({ DEV_FREE: "1" }), {
    rpc: fakeRpc({ accounts: { [mint]: mintAccount({ mintAuthority: addr() }) } }),
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  await withApp(app, async (base) => {
    const init = await rpcCall(base, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    assert.equal(init.result.serverInfo.name, "solana-preflight");
    const list = await rpcCall(base, "tools/list", {}, 2);
    assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ["paid_endpoints", "quote_check", "token_verdict"]);
    const call = await rpcCall(base, "tools/call", { name: "token_verdict", arguments: { mint } }, 3);
    const out = JSON.parse(call.result.content[0].text);
    assert.ok(["proceed", "caution", "avoid"].includes(out.verdict.decision));
    assert.equal((await fetch(`${base}/mcp`)).status, 405);
  });
});
