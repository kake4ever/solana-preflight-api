// Optional market context for the free demo page only.
// CoinGecko's API terms forbid reselling or redistributing their data, so this is never part of the paid API.
// Anything shown from it must carry the attribution "Data by Coingecko API" (Long Tail hackathon wording).

export const COINGECKO_ATTRIBUTION = "Data by Coingecko API";

export async function fetchCoinGeckoPrice(mint, config, fetchImpl = globalThis.fetch) {
  if (!config.coingeckoApiKey) return null;
  const pro = config.coingeckoPlan === "pro";
  const base = pro ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
  const header = pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
  const url =
    `${base}/simple/token_price/solana?contract_addresses=${encodeURIComponent(mint)}` +
    "&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true";
  const res = await fetchImpl(url, { headers: { [header]: config.coingeckoApiKey, accept: "application/json" } });
  if (!res.ok) return null;
  const body = await res.json();
  const row = body?.[mint] ?? body?.[mint.toLowerCase()];
  if (!row) return { attribution: COINGECKO_ATTRIBUTION, listed: false };
  return {
    attribution: COINGECKO_ATTRIBUTION,
    listed: true,
    usd: row.usd ?? null,
    marketCapUsd: row.usd_market_cap ?? null,
    volume24hUsd: row.usd_24h_vol ?? null,
    change24hPercent: row.usd_24h_change ?? null,
  };
}
