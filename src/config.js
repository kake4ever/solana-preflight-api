// All settings come from environment variables. Nothing secret is needed to run the paid API:
// PAY_TO is a public receiving address. Never put a private key or seed phrase in this file or in .env.

export const NETWORKS = {
  "solana-devnet": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  "solana-mainnet": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
};

// Optional second payment option: USDC on Base for EVM-wallet agents (most x402 buyers today).
export const BASE_NETWORKS = {
  "solana-devnet": "eip155:84532", // Base Sepolia while testing
  "solana-mainnet": "eip155:8453", // Base mainnet
};

const DEFAULT_FACILITATOR = {
  "solana-devnet": "https://x402.org/facilitator",
  "solana-mainnet": "https://facilitator.payai.network",
};

export function loadConfig(env = process.env) {
  const paymentNetwork = env.PAYMENT_NETWORK ?? "solana-devnet";
  if (!NETWORKS[paymentNetwork]) throw new Error(`PAYMENT_NETWORK must be one of: ${Object.keys(NETWORKS).join(", ")}`);
  const devFree = env.DEV_FREE === "1";
  const payTo = env.PAY_TO ?? "";
  if (!devFree && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(payTo)) {
    throw new Error(
      "PAY_TO must be the public Solana address that receives USDC. For local testing without payments, set DEV_FREE=1.",
    );
  }
  if (devFree && paymentNetwork === "solana-mainnet") throw new Error("DEV_FREE=1 is not allowed with solana-mainnet.");
  const payToBase = (env.PAY_TO_BASE ?? "").trim();
  if (payToBase && !/^0x[0-9a-fA-F]{40}$/.test(payToBase)) {
    throw new Error("PAY_TO_BASE must be a public EVM address (0x followed by 40 hex characters), or left empty.");
  }
  const contactEmail = (env.CONTACT_EMAIL ?? "").trim();
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw new Error("CONTACT_EMAIL is not an email address.");
  return {
    port: Number(env.PORT ?? 4021),
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? `http://localhost:${env.PORT ?? 4021}`).replace(/\/$/, ""),
    paymentNetwork,
    caip2: NETWORKS[paymentNetwork],
    facilitatorUrl: env.FACILITATOR_URL ?? DEFAULT_FACILITATOR[paymentNetwork],
    payTo,
    // Base is off unless PAY_TO_BASE is set. Same facilitator (PayAI supports Base exact v2, no API key).
    payToBase: devFree ? "" : payToBase,
    baseCaip2: BASE_NETWORKS[paymentNetwork],
    contactEmail,
    devFree,
    // The data the API explains is read from this RPC. Payments and data can use different clusters:
    // e.g. pay on devnet while testing, but explain mainnet transactions.
    dataRpcUrl: env.DATA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
    priceTx: env.PRICE_TX ?? "$0.02",
    priceToken: env.PRICE_TOKEN ?? "$0.01",
    demoLimitPerHour: Number(env.DEMO_LIMIT_PER_HOUR ?? 20),
    paidLimitPerMinute: Number(env.PAID_LIMIT_PER_MINUTE ?? 120),
    coingeckoApiKey: env.COINGECKO_API_KEY ?? "",
    coingeckoPlan: env.COINGECKO_PLAN ?? "demo",
  };
}
