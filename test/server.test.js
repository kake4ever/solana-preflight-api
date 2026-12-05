import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { addr, fakeRpc, sig, swapTx } from "./helpers.js";

const PAY_TO = addr();
const FEE_PAYER = addr();

function listen(app) {
  return new Promise((resolve) => {
    const srv = app.listen(0, () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}

// Stands in for a real facilitator (x402.org testnet or PayAI). Records what the server asked it to do.
function mockFacilitator({ valid = true } = {}) {
  const calls = { verify: 0, settle: 0 };
  return {
    calls,
    async getSupported() {
      return {
        kinds: [{ x402Version: 2, scheme: "exact", network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", extra: { feePayer: FEE_PAYER } }],
        extensions: ["bazaar"],
        signers: {},
      };
    },
    async verify() {
      calls.verify++;
      return valid ? { isValid: true, payer: "BuyerAgent111111111111111111111111111111111" } : { isValid: false, invalidReason: "insufficient_funds" };
    },
    async settle(_payload, req) {
      calls.settle++;
      return { success: true, transaction: sig(), network: req.network, payer: "BuyerAgent111111111111111111111111111111111" };
    },
  };
}

const decode = (h) => JSON.parse(Buffer.from(h, "base64").toString("utf8"));
const encode = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

test("config refuses to start without a receiving address unless DEV_FREE", () => {
  assert.throws(() => loadConfig({}), /PAY_TO/);
  assert.throws(() => loadConfig({ DEV_FREE: "1", PAYMENT_NETWORK: "solana-mainnet" }), /not allowed/);
  assert.equal(loadConfig({ PAY_TO }).caip2, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1");
});

test("free routes describe the service", async () => {
  const app = createApp(loadConfig({ PAY_TO }), { rpc: fakeRpc(), facilitatorClient: mockFacilitator() });
  const { srv, base } = await listen(app);
  try {
    const info = await (await fetch(`${base}/`)).json();
    assert.equal(info.payment.payTo, PAY_TO);
    assert.equal(info.endpoints.length, 2);
    const llms = await (await fetch(`${base}/llms.txt`)).text();
    assert.match(llms, /x402/);
    const html = await fetch(`${base}/demo/`);
    assert.equal(html.status, 200);
  } finally {
    srv.close();
  }
});

test("bad input with a payment gets 400 and is never verified or charged", async () => {
  const fac = mockFacilitator();
  const app = createApp(loadConfig({ PAY_TO }), { rpc: fakeRpc(), facilitatorClient: fac });
  const { srv, base } = await listen(app);
  try {
    const good = `${base}/v1/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/check`;
    const pr = decode((await fetch(good)).headers.get("payment-required"));
    const payment = { x402Version: 2, resource: pr.resource, accepted: pr.accepts[0], payload: { transaction: "dGVzdA==" } };
    const r = await fetch(`${base}/v1/token/not-a-mint!/check`, { headers: { "PAYMENT-SIGNATURE": encode(payment) } });
    assert.equal(r.status, 400);
    assert.equal(fac.calls.verify, 0);
    assert.equal(fac.calls.settle ?? 0, 0);
  } finally {
    srv.close();
  }
});

test("an unpaid probe with a placeholder path still gets the 402 price challenge", async () => {
  const fac = mockFacilitator();
  const app = createApp(loadConfig({ PAY_TO }), { rpc: fakeRpc(), facilitatorClient: fac });
  const { srv, base } = await listen(app);
  try {
    const r = await fetch(`${base}/v1/tx/%7Bsignature%7D/explain`);
    assert.equal(r.status, 402);
    assert.ok(r.headers.get("payment-required"));
    assert.equal(fac.calls.verify, 0);
  } finally {
    srv.close();
  }
});

test("unpaid call gets HTTP 402 with Solana USDC requirements and discovery info", async () => {
  const app = createApp(loadConfig({ PAY_TO, PRICE_TOKEN: "$0.01" }), { rpc: fakeRpc(), facilitatorClient: mockFacilitator() });
  const { srv, base } = await listen(app);
  try {
    const r = await fetch(`${base}/v1/token/${addr()}/check`);
    assert.equal(r.status, 402);
    const header = r.headers.get("payment-required");
    assert.ok(header, "PAYMENT-REQUIRED header present");
    const pr = decode(header);
    assert.equal(pr.x402Version, 2);
    const req = pr.accepts[0];
    assert.equal(req.scheme, "exact");
    assert.equal(req.network, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1");
    assert.equal(req.payTo, PAY_TO);
    assert.equal(req.amount, "10000"); // $0.01 in USDC base units (6 decimals)
    assert.equal(req.extra.feePayer, FEE_PAYER);
    assert.ok(pr.extensions?.bazaar, "bazaar discovery extension declared");
  } finally {
    srv.close();
  }
});

test("paid call: verify, serve the result, then settle", async () => {
  const s = sig();
  const fac = mockFacilitator();
  const rpc = fakeRpc({ txs: { [s]: swapTx() } });
  const app = createApp(loadConfig({ PAY_TO }), { rpc, facilitatorClient: fac });
  const { srv, base } = await listen(app);
  try {
    const url = `${base}/v1/tx/${s}/explain`;
    const pr = decode((await fetch(url)).headers.get("payment-required"));
    const payment = { x402Version: 2, resource: pr.resource, accepted: pr.accepts[0], payload: { transaction: "dGVzdA==" } };
    const r = await fetch(url, { headers: { "PAYMENT-SIGNATURE": encode(payment) } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.type, "swap");
    assert.ok(r.headers.get("payment-response"), "settlement receipt header present");
    assert.equal(fac.calls.verify, 1);
    assert.equal(fac.calls.settle, 1);
  } finally {
    srv.close();
  }
});

test("paid call for a missing transaction is NOT settled (buyer not charged)", async () => {
  const s = sig();
  const fac = mockFacilitator();
  const app = createApp(loadConfig({ PAY_TO }), { rpc: fakeRpc(), facilitatorClient: fac });
  const { srv, base } = await listen(app);
  try {
    const url = `${base}/v1/tx/${s}/explain`;
    const pr = decode((await fetch(url)).headers.get("payment-required"));
    const payment = { x402Version: 2, resource: pr.resource, accepted: pr.accepts[0], payload: { transaction: "dGVzdA==" } };
    const r = await fetch(url, { headers: { "PAYMENT-SIGNATURE": encode(payment) } });
    assert.equal(r.status, 404);
    assert.equal(fac.calls.verify, 1);
    assert.equal(fac.calls.settle, 0);
  } finally {
    srv.close();
  }
});

test("invalid payment is refused with 402 and never settled", async () => {
  const s = sig();
  const fac = mockFacilitator({ valid: false });
  const app = createApp(loadConfig({ PAY_TO }), { rpc: fakeRpc({ txs: { [s]: swapTx() } }), facilitatorClient: fac });
  const { srv, base } = await listen(app);
  try {
    const url = `${base}/v1/tx/${s}/explain`;
    const pr = decode((await fetch(url)).headers.get("payment-required"));
    const payment = { x402Version: 2, resource: pr.resource, accepted: pr.accepts[0], payload: { transaction: "dGVzdA==" } };
    const r = await fetch(url, { headers: { "PAYMENT-SIGNATURE": encode(payment) } });
    assert.equal(r.status, 402);
    assert.equal(fac.calls.settle, 0);
  } finally {
    srv.close();
  }
});

test("demo route is free and rate-limited", async () => {
  const s = sig();
  const app = createApp(loadConfig({ PAY_TO, DEMO_LIMIT_PER_HOUR: "2" }), {
    rpc: fakeRpc({ txs: { [s]: swapTx() } }),
    facilitatorClient: mockFacilitator(),
  });
  const { srv, base } = await listen(app);
  try {
    assert.equal((await fetch(`${base}/demo/api/tx/${s}`)).status, 200);
    assert.equal((await fetch(`${base}/demo/api/tx/${s}`)).status, 200);
    assert.equal((await fetch(`${base}/demo/api/tx/${s}`)).status, 429);
  } finally {
    srv.close();
  }
});

test("DEV_FREE mode serves paid routes without a paywall (local testing only)", async () => {
  const s = sig();
  const app = createApp(loadConfig({ DEV_FREE: "1" }), { rpc: fakeRpc({ txs: { [s]: swapTx() } }) });
  const { srv, base } = await listen(app);
  try {
    const r = await fetch(`${base}/v1/tx/${s}/explain`);
    assert.equal(r.status, 200);
  } finally {
    srv.close();
  }
});
