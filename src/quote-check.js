// Swap price check: compares what a swap gives you with Coingecko's market prices
// for both tokens, and blocks the trade when the loss is larger than allowed.

import { WSOL_MINT } from "./known.js";

export const DEFAULT_MAX_LOSS_PERCENT = 3;

export function priceMint(mint) {
  return !mint || mint === "SOL" ? WSOL_MINT : mint;
}

export function checkQuote({ sell, sellAmount, buy, buyAmount, maxLossPercent = DEFAULT_MAX_LOSS_PERCENT }, prices) {
  const sellPrice = prices?.[priceMint(sell)] ?? null;
  const buyPrice = prices?.[priceMint(buy)] ?? null;
  const out = {
    sell: { mint: priceMint(sell), amount: sellAmount, priceUsd: sellPrice, valueUsd: null },
    buy: { mint: priceMint(buy), amount: buyAmount, priceUsd: buyPrice, valueUsd: null },
    maxLossPercent,
    lossPercent: null,
    decision: "unknown",
    reason: "",
  };
  if (sellPrice === null || buyPrice === null) {
    out.reason = `Coingecko has no price for ${sellPrice === null ? "the token sold" : "the token bought"}, so the quote can't be checked.`;
    return out;
  }
  out.sell.valueUsd = sellAmount * sellPrice;
  out.buy.valueUsd = buyAmount * buyPrice;
  if (!(out.sell.valueUsd > 0)) {
    out.reason = "The amount sold has no value to compare against.";
    return out;
  }
  out.lossPercent = Math.round(((out.sell.valueUsd - out.buy.valueUsd) / out.sell.valueUsd) * 10000) / 100;
  if (out.lossPercent > maxLossPercent) {
    out.decision = "block";
    out.reason = `You give $${out.sell.valueUsd.toFixed(2)} and get $${out.buy.valueUsd.toFixed(2)} at Coingecko prices: ${out.lossPercent}% worse than market, above the ${maxLossPercent}% limit.`;
  } else {
    out.decision = "allow";
    out.reason = `You give $${out.sell.valueUsd.toFixed(2)} and get $${out.buy.valueUsd.toFixed(2)} at Coingecko prices: ${Math.abs(out.lossPercent)}% ${out.lossPercent >= 0 ? "worse" : "better"} than market, within the ${maxLossPercent}% limit.`;
  }
  return out;
}

// For an explained swap: the fee payer's main asset spent and main asset received.
export function swapLegs(explained) {
  // Ignore SOL moves small enough to be rent or fees.
  const changes = (explained?.feePayerNetChanges ?? [])
    .map((c) => ({ mint: c.mint ?? "SOL", amount: Number(c.change) }))
    .filter((c) => Number.isFinite(c.amount) && !(c.mint === "SOL" && Math.abs(c.amount) < 0.003));
  const spent = changes.find((c) => c.amount < 0);
  const got = changes.find((c) => c.amount > 0);
  if (!spent || !got) return null;
  return { sell: spent.mint, sellAmount: -spent.amount, buy: got.mint, buyAmount: got.amount };
}
