import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchCoinGeckoPrice, COINGECKO_ATTRIBUTION } from "../src/coingecko.js";

const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

test("no API key means no CoinGecko call", async () => {
  let called = false;
  const out = await fetchCoinGeckoPrice(MINT, { coingeckoApiKey: "" }, async () => { called = true; });
  assert.equal(out, null);
  assert.equal(called, false);
});

test("uses the demo host and header, and always carries attribution", async () => {
  let seen;
  const fakeFetch = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, json: async () => ({ [MINT]: { usd: 1, usd_market_cap: 5, usd_24h_vol: 2, usd_24h_change: 0.1 } }) };
  };
  const out = await fetchCoinGeckoPrice(MINT, { coingeckoApiKey: "k", coingeckoPlan: "demo" }, fakeFetch);
  assert.match(seen.url, /^https:\/\/api\.coingecko\.com\/api\/v3\/simple\/token_price\/solana/);
  assert.equal(seen.opts.headers["x-cg-demo-api-key"], "k");
  assert.equal(out.attribution, COINGECKO_ATTRIBUTION);
  assert.equal(out.usd, 1);
});
