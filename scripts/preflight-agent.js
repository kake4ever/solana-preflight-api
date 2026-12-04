#!/usr/bin/env node
// Preflight agent: decides on its own whether a planned Solana swap should go ahead.
// It checks the token being bought (Solana on-chain facts + Coingecko onchain market data)
// and the swap quote (against Coingecko prices), then prints GO or NO-GO with its reasons.
// Exit code 0 = GO, 1 = NO-GO, so a trading bot can gate its swap on this script.
//
// Usage:
//   node scripts/preflight-agent.js <sell mint|SOL> <sell amount> <buy mint|SOL> <buy amount> [maxLossPercent]
// Env: PREFLIGHT_URL (default https://solana-preflight.onrender.com)

const base = (process.env.PREFLIGHT_URL || "https://solana-preflight.onrender.com").replace(/\/$/, "");
const [sell, sellAmount, buy, buyAmount, maxLoss = "3"] = process.argv.slice(2);
if (!sell || !sellAmount || !buy || !buyAmount) {
  console.error("Usage: node scripts/preflight-agent.js <sell mint|SOL> <sell amount> <buy mint|SOL> <buy amount> [maxLossPercent]");
  process.exit(2);
}

async function getJson(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body.message || body.error || ""}`.trim());
  return body;
}

const log = (s = "") => console.log(s);
const reasons = [];
let go = true;

// 1. The token being bought (skip for SOL).
if (buy !== "SOL") {
  const t = await getJson(`${base}/agent/token/${buy}/verdict`);
  const name = t.check.metadata ? `${t.check.metadata.name} (${t.check.metadata.symbol})` : buy;
  log(`Token: ${name}`);
  log(`Token verdict: ${t.verdict.decision.toUpperCase()} - ${t.verdict.headline}`);
  for (const r of t.verdict.reasons.filter((r) => r.severity !== "info"))
    log(`  [${r.severity}] (${r.source === "coingecko" ? "Coingecko" : "Solana on-chain"}) ${r.text}`);
  if (t.verdict.decision === "avoid") {
    go = false;
    reasons.push("token verdict is AVOID");
  }
}

// 2. The swap quote against Coingecko prices.
const q = await getJson(
  `${base}/agent/quote-check?sell=${encodeURIComponent(sell)}&sellAmount=${sellAmount}&buy=${encodeURIComponent(buy)}&buyAmount=${buyAmount}&maxLossPercent=${maxLoss}`,
);
log(`Quote check: ${q.decision.toUpperCase()} - ${q.reason}`);
if (q.decision === "block") {
  go = false;
  reasons.push(`quote is ${q.lossPercent}% worse than market`);
}

log();
log(go ? "DECISION: GO" : `DECISION: NO-GO (${reasons.join("; ")})`);
log("Market data: Data by Coingecko API. Not financial advice.");
process.exit(go ? 0 : 1);
