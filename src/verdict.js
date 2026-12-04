// Preflight agent verdict: combines the on-chain token check (Solana RPC) with
// Coingecko onchain market data into one grounded decision: proceed, caution or avoid.
// Every reason names its source and the figure behind it, so an agent can show its work.

export const LIQUIDITY_HIGH_RISK_USD = 10_000;
export const LIQUIDITY_MEDIUM_RISK_USD = 50_000;

const usd = (n) => `$${Math.round(n).toLocaleString("en-US")}`;

export function buildVerdict(check, cg, { now = Date.now() } = {}) {
  const reasons = [];
  const add = (severity, source, id, text, value = null) => reasons.push({ severity, source, id, text, value });

  // Solana on-chain facts from the token check.
  for (const f of check.risk.flags) {
    if (f.severity === "high" || f.severity === "medium") add(f.severity, "solana", f.id, f.detail);
  }

  // Coingecko onchain market facts.
  if (!cg) {
    add("info", "coingecko", "coingecko_not_configured", "Coingecko data not configured; verdict uses on-chain facts only.");
  } else if (!cg.available) {
    add("info", "coingecko", "coingecko_unavailable", "Coingecko onchain data was unavailable for this check.");
  } else if (!cg.indexed || cg.poolCount === 0 || cg.liquidityUsd === null) {
    add("medium", "coingecko", "no_pool", "Coingecko finds no DEX pool for this token, so it may not be tradable.");
  } else {
    if (cg.liquidityUsd < LIQUIDITY_HIGH_RISK_USD)
      add("high", "coingecko", "thin_liquidity", `Only ${usd(cg.liquidityUsd)} of liquidity across its pools; a trade will move the price hard.`, cg.liquidityUsd);
    else if (cg.liquidityUsd < LIQUIDITY_MEDIUM_RISK_USD)
      add("medium", "coingecko", "low_liquidity", `Liquidity is ${usd(cg.liquidityUsd)} across its pools.`, cg.liquidityUsd);
    if (cg.topPool?.createdAt) {
      const hours = (now - Date.parse(cg.topPool.createdAt)) / 3_600_000;
      if (hours >= 0 && hours < 24)
        add("medium", "coingecko", "new_pool", `Its main pool (${cg.topPool.name ?? cg.topPool.dex ?? "pool"}) was created ${hours.toFixed(1)} hours ago.`, Math.round(hours * 10) / 10);
    }
  }
  if (cg?.available) {
    if (cg.isHoneypot === true) add("high", "coingecko", "honeypot", "Coingecko flags this token as a honeypot: buyers may not be able to sell.");
    if (cg.gtScore !== null && cg.gtScore < 30)
      add("medium", "coingecko", "low_gt_score", `GeckoTerminal trust score is ${cg.gtScore.toFixed(0)}/100.`, cg.gtScore);
    if (cg.holders?.top10Percent !== null && cg.holders?.top10Percent >= 60)
      add("medium", "coingecko", "top10_concentration", `Top 10 holders own ${cg.holders.top10Percent.toFixed(1)}% of supply (all holder types, per Coingecko).`, cg.holders.top10Percent);
    if (cg.developerHoldingPercent !== null && cg.developerHoldingPercent >= 10)
      add("medium", "coingecko", "developer_holding", `The developer wallet holds ${cg.developerHoldingPercent.toFixed(1)}% of supply.`, cg.developerHoldingPercent);
    if (cg.launchpad && cg.launchpad.completed === false)
      add("medium", "coingecko", "on_bonding_curve", `Still on a launchpad bonding curve (${Number(cg.launchpad.graduation_percentage ?? 0).toFixed(0)}% to graduation).`);
  }

  const high = reasons.filter((r) => r.severity === "high").length;
  const medium = reasons.filter((r) => r.severity === "medium").length;
  const decision = high ? "avoid" : medium ? "caution" : "proceed";
  const headline =
    decision === "avoid"
      ? `Avoid: ${high} serious issue${high > 1 ? "s" : ""} found.`
      : decision === "caution"
        ? `Caution: ${medium} issue${medium > 1 ? "s" : ""} to weigh before trading.`
        : "Proceed: no red flags in on-chain or Coingecko data.";
  return { decision, headline, reasons, sources: ["Solana RPC (on-chain)", cg?.available ? "Data by Coingecko API" : null].filter(Boolean) };
}
