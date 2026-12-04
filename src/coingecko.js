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

// ---- Coingecko onchain (GeckoTerminal) data ---------------------------------
// Used by the free preflight agent routes, never by the paid x402 routes.

function cgBase(config) {
  const pro = config.coingeckoPlan === "pro";
  return {
    base: pro ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3",
    header: pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key",
  };
}

async function cgGet(path, config, fetchImpl) {
  const { base, header } = cgBase(config);
  const res = await fetchImpl(`${base}${path}`, {
    headers: { [header]: config.coingeckoApiKey, accept: "application/json" },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Coingecko HTTP ${res.status}`);
  return res.json();
}

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const yesNo = (v) => (v === "yes" ? true : v === "no" ? false : null);

// Token market data, top pool, GT score and holder distribution for a Solana token.
export async function fetchOnchainToken(mint, config, fetchImpl = globalThis.fetch) {
  if (!config.coingeckoApiKey) return null;
  const addr = encodeURIComponent(mint);
  const [dataRes, infoRes] = await Promise.allSettled([
    cgGet(`/onchain/networks/solana/tokens/${addr}?include=top_pools`, config, fetchImpl),
    cgGet(`/onchain/networks/solana/tokens/${addr}/info`, config, fetchImpl),
  ]);
  const data = dataRes.status === "fulfilled" ? dataRes.value : null;
  const info = infoRes.status === "fulfilled" ? infoRes.value : null;
  if (dataRes.status === "rejected" && infoRes.status === "rejected") {
    return { attribution: COINGECKO_ATTRIBUTION, available: false, error: "Coingecko onchain data unavailable." };
  }
  const a = data?.data?.attributes ?? {};
  const i = info?.data?.attributes ?? {};
  const pools = (data?.included ?? []).filter((p) => p.type === "pool").map((p) => ({
    address: p.attributes?.address ?? null,
    name: p.attributes?.name ?? null,
    dex: p.relationships?.dex?.data?.id ?? null,
    reserveUsd: num(p.attributes?.reserve_in_usd),
    volume24hUsd: num(p.attributes?.volume_usd?.h24),
    createdAt: p.attributes?.pool_created_at ?? null,
  }));
  pools.sort((x, y) => (y.reserveUsd ?? 0) - (x.reserveUsd ?? 0));
  const dist = i.holders?.distribution_percentage ?? null;
  return {
    attribution: COINGECKO_ATTRIBUTION,
    source: "Coingecko onchain API (GeckoTerminal)",
    available: true,
    indexed: !!(data || info),
    priceUsd: num(a.price_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    liquidityUsd: num(a.total_reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    topPool: pools[0] ?? null,
    poolCount: pools.length,
    gtScore: num(i.gt_score),
    gtVerified: i.gt_verified ?? null,
    holders: i.holders
      ? { count: num(i.holders.count), top10Percent: num(dist?.top_10), lastUpdated: i.holders.last_updated ?? null }
      : null,
    mintAuthority: yesNo(i.mint_authority),
    freezeAuthority: yesNo(i.freeze_authority),
    isHoneypot: i.is_honeypot === true ? true : i.is_honeypot === false ? false : null,
    developerHoldingPercent: num(i.developer_holding_percentage),
    launchpad: a.launchpad_details ?? i.launchpad_details ?? null,
    coingeckoCoinId: a.coingecko_coin_id ?? i.coingecko_coin_id ?? null,
  };
}

// Current USD prices for up to 30 Solana tokens, from Coingecko onchain prices.
export async function fetchOnchainPrices(mints, config, fetchImpl = globalThis.fetch) {
  if (!config.coingeckoApiKey) return null;
  const list = [...new Set(mints)].map(encodeURIComponent).join(",");
  const body = await cgGet(`/onchain/simple/networks/solana/token_price/${list}`, config, fetchImpl);
  const prices = body?.data?.attributes?.token_prices ?? {};
  const out = {};
  for (const m of mints) out[m] = num(prices[m] ?? prices[m.toLowerCase()]);
  return out;
}
