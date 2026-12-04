import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVerdict } from "../src/verdict.js";
import { checkQuote, swapLegs } from "../src/quote-check.js";
import { fetchOnchainToken, fetchOnchainPrices } from "../src/coingecko.js";
import { createApp } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { addr, fakeRpc, mintAccount, USDC, WSOL } from "./helpers.js";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const check = (flags = []) => ({ risk: { flags } });
const cg = (o = {}) => ({
  available: true, indexed: true, poolCount: 3, liquidityUsd: 2_000_000, gtScore: 80, isHoneypot: false,
  holders: { top10Percent: 20 }, developerHoldingPercent: 0, launchpad: null,
  topPool: { name: "X / SOL", createdAt: "2025-01-01T00:00:00Z" }, ...o,
});

test("verdict proceeds when on-chain and Coingecko data are clean", () => {
  const v = buildVerdict(check(), cg(), { now: NOW });
  assert.equal(v.decision, "proceed");
  assert.deepEqual(v.reasons, []);
});

test("thin liquidity from Coingecko alone makes the verdict avoid", () => {
  const v = buildVerdict(check(), cg({ liquidityUsd: 4200 }), { now: NOW });
  assert.equal(v.decision, "avoid");
  assert.equal(v.reasons[0].source, "coingecko");
  assert.equal(v.reasons[0].id, "thin_liquidity");
  assert.match(v.reasons[0].text, /\$4,200/);
});

test("verdict mixes Solana and Coingecko reasons with their sources", () => {
  const v = buildVerdict(
    check([{ id: "mint_authority_active", severity: "high", detail: "Someone can still mint new supply." }]),
    cg({ topPool: { name: "NEW / SOL", createdAt: "2026-12-04T09:00:00Z" }, developerHoldingPercent: 15 }),
    { now: NOW },
  );
  assert.equal(v.decision, "avoid");
  const ids = v.reasons.map((r) => `${r.source}:${r.id}`);
  assert.ok(ids.includes("solana:mint_authority_active"));
  assert.ok(ids.includes("coingecko:new_pool"));
  assert.ok(ids.includes("coingecko:developer_holding"));
});

test("no pool on Coingecko is a caution, and missing Coingecko data never blocks", () => {
  assert.equal(buildVerdict(check(), cg({ indexed: false, poolCount: 0, liquidityUsd: null }), { now: NOW }).decision, "caution");
  assert.equal(buildVerdict(check(), { available: false }, { now: NOW }).decision, "proceed");
  assert.equal(buildVerdict(check(), null, { now: NOW }).decision, "proceed");
});

test("quote check blocks a swap that loses more than the limit at Coingecko prices", () => {
  const prices = { [WSOL]: 200, [USDC]: 1 };
  const bad = checkQuote({ sell: "SOL", sellAmount: 1, buy: USDC, buyAmount: 180 }, prices);
  assert.equal(bad.decision, "block");
  assert.equal(bad.lossPercent, 10);
  const ok = checkQuote({ sell: "SOL", sellAmount: 1, buy: USDC, buyAmount: 199 }, prices);
  assert.equal(ok.decision, "allow");
  const unknown = checkQuote({ sell: "SOL", sellAmount: 1, buy: addr(), buyAmount: 5 }, prices);
  assert.equal(unknown.decision, "unknown");
});

test("swap legs ignore rent-sized SOL moves", () => {
  const legs = swapLegs({ feePayerNetChanges: [
    { asset: "SOL", mint: null, change: "-0.00204" },
    { asset: "USDC", mint: USDC, change: "-50" },
    { asset: "X", mint: "Xmint", change: "1000" },
  ] });
  assert.deepEqual(legs, { sell: USDC, sellAmount: 50, buy: "Xmint", buyAmount: 1000 });
});

function fakeCoingecko(mint) {
  return async (url) => {
    if (url.includes(`/tokens/${mint}/info`))
      return { ok: true, status: 200, json: async () => ({ data: { attributes: {
        gt_score: 22.5, gt_verified: false, holders: { count: 812, distribution_percentage: { top_10: "71.2" } },
        mint_authority: "no", freeze_authority: "no", is_honeypot: "unknown", developer_holding_percentage: "3.1" } } }) };
    if (url.includes(`/tokens/${mint}?include=top_pools`))
      return { ok: true, status: 200, json: async () => ({
        data: { attributes: { price_usd: "0.0012", fdv_usd: "1200000", market_cap_usd: null, total_reserve_in_usd: "8123.5", volume_usd: { h24: "40000" } } },
        included: [{ type: "pool", attributes: { address: "P1", name: "TKN / SOL", reserve_in_usd: "16000", volume_usd: { h24: "40000" }, pool_created_at: "2026-12-04T10:00:00Z" }, relationships: { dex: { data: { id: "pumpswap" } } } }],
      }) };
    if (url.includes("/onchain/simple/networks/solana/token_price/"))
      return { ok: true, status: 200, json: async () => ({ data: { attributes: { token_prices: { [WSOL]: "200", [USDC]: "1" } } } }) };
    return { ok: false, status: 500, json: async () => ({}) };
  };
}

test("parses Coingecko onchain token data with the pro host and header", async () => {
  const mint = addr();
  const seen = [];
  const f = fakeCoingecko(mint);
  const out = await fetchOnchainToken(mint, { coingeckoApiKey: "k", coingeckoPlan: "pro" }, async (url, opts) => {
    seen.push({ url, key: opts.headers["x-cg-pro-api-key"] });
    return f(url);
  });
  assert.ok(seen.every((s) => s.url.startsWith("https://pro-api.coingecko.com/api/v3/onchain/") && s.key === "k"));
  assert.equal(out.liquidityUsd, 8123.5);
  assert.equal(out.gtScore, 22.5);
  assert.equal(out.holders.top10Percent, 71.2);
  assert.equal(out.topPool.dex, "pumpswap");
  assert.equal(out.mintAuthority, false);
  assert.equal(out.isHoneypot, null);
  const prices = await fetchOnchainPrices([WSOL, USDC], { coingeckoApiKey: "k", coingeckoPlan: "pro" }, f);
  assert.deepEqual(prices, { [WSOL]: 200, [USDC]: 1 });
});

test("free agent routes return a grounded verdict and a quote check", async () => {
  const mint = addr();
  const app = createApp(loadConfig({ DEV_FREE: "1", COINGECKO_API_KEY: "k", COINGECKO_PLAN: "pro" }), {
    rpc: fakeRpc({ accounts: { [mint]: mintAccount() } }),
    fetchImpl: fakeCoingecko(mint),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const v = await (await fetch(`${base}/agent/token/${mint}/verdict`)).json();
    assert.equal(v.verdict.decision, "avoid");
    assert.ok(v.verdict.reasons.some((r) => r.id === "thin_liquidity" && r.source === "coingecko"));
    assert.equal(v.coingecko.attribution, "Data by Coingecko API");
    const q = await (await fetch(`${base}/agent/quote-check?sell=SOL&sellAmount=1&buy=${USDC}&buyAmount=150`)).json();
    assert.equal(q.decision, "block");
    assert.equal((await fetch(`${base}/agent/quote-check?sell=SOL`)).status, 400);
  } finally {
    server.close();
  }
});
