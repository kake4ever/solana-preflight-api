// Solana Preflight API: pay-per-call Solana transaction explainer and token safety check for AI agents.
// Paid routes use x402 (USDC on Solana). Free routes describe the service and serve a rate-limited demo.

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";

import { loadConfig } from "./config.js";
import { createRpc } from "./rpc.js";
import { buildVerdict } from "./verdict.js";
import { checkQuote, priceMint, swapLegs, DEFAULT_MAX_LOSS_PERCENT } from "./quote-check.js";
import { explainTransaction } from "./explain.js";
import { checkToken, DISCLAIMER } from "./token-check.js";
import { ADDRESS_RE, SIGNATURE_RE } from "./known.js";
import { COINGECKO_ATTRIBUTION, fetchOnchainPrices, fetchOnchainToken } from "./coingecko.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---- small helpers -------------------------------------------------------

function rateLimiter({ limit, windowMs }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip ?? "unknown";
    const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (arr.length >= limit) {
      res.setHeader("Retry-After", Math.ceil(windowMs / 1000));
      return res.status(429).json({ error: "rate_limited", message: "Too many requests. Try again later." });
    }
    arr.push(now);
    hits.set(key, arr);
    if (hits.size > 10_000) hits.clear();
    next();
  };
}

class LruCache {
  constructor(max = 500) {
    this.max = max;
    this.map = new Map();
  }
  get(k) {
    if (!this.map.has(k)) return undefined;
    const v = this.map.get(k);
    this.map.delete(k);
    this.map.set(k, v);
    return v;
  }
  set(k, v) {
    this.map.delete(k);
    this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
}

// Reject malformed input BEFORE the paywall, so an agent never pays for a request that cannot succeed.
// A call that carries a payment is checked before the paywall, so bad input is never charged.
// A call without a payment always gets the 402 price challenge first (catalog probes and
// agents reading the price need it), and the input is checked once they pay.
function validateParam(name, re, label) {
  return (req, res, next) => {
    const paying = req.get("payment-signature") || req.get("x-payment");
    const v = req.params[name];
    if (paying && !re.test(v)) return res.status(400).json({ error: "bad_request", message: `Not a valid Solana ${label}. You were not charged.` });
    next();
  };
}

// ---- service logic shared by paid and demo routes ------------------------

export function createService(rpc) {
  const txCache = new LruCache(1000);
  const tokenCache = new LruCache(500);
  const TOKEN_TTL_MS = 60_000;

  return {
    async explain(sig) {
      const hit = txCache.get(sig);
      if (hit) return hit;
      const tx = await rpc.getTransaction(sig);
      if (!tx) return null;
      const out = explainTransaction(tx, sig);
      txCache.set(sig, out); // confirmed transactions do not change
      return out;
    },
    async token(mint) {
      const hit = tokenCache.get(mint);
      if (hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.value;
      const value = await checkToken(rpc, mint);
      tokenCache.set(mint, { at: Date.now(), value });
      return value;
    },
  };
}

function sendError(res, err) {
  console.error("[preflight]", err?.message ?? err);
  // 5xx means the paywall does not settle, so the caller is not charged.
  res.status(503).json({ error: "upstream_unavailable", message: "Solana RPC did not answer. You were not charged." });
}

// ---- routes config for x402 ---------------------------------------------

const TX_EXAMPLE = {
  signature: "5h…example",
  status: "success",
  type: "swap",
  summary: "Wallet 7xKX…sAsU swapped 1.5 SOL for 2,000 USDC via Jupiter Aggregator v6. Fee 0.000005 SOL.",
  feePayerNetChanges: [
    { asset: "SOL", change: "-1.5" },
    { asset: "USDC", change: "2000" },
  ],
};

const TOKEN_EXAMPLE = {
  found: true,
  mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  program: "spl-token",
  mintAuthority: "BJE5…k6Ff",
  freezeAuthority: "7dGb…ijB4",
  risk: { score: 55, level: "high", flags: [{ id: "mint_authority_active", severity: "high" }] },
  disclaimer: DISCLAIMER,
};

export const SERVICE_NAME = "Solana Preflight";
export const SERVICE_TAGS = ["solana", "token-safety", "transactions", "trading", "defi"];

// What an agent sees in the body of a 402 when it calls a paid route without paying.
// The price itself is in the PAYMENT-REQUIRED header; this body tells a confused agent what to do next.
function unpaidBody(config) {
  return () => ({
    contentType: "application/json",
    body: {
      error: "payment_required",
      message:
        "This route costs USDC per call over x402 v2. Read the PAYMENT-REQUIRED header, sign the payment with an x402 client " +
        "(for example @x402/fetch), and retry with the PAYMENT-SIGNATURE header. Bad input and not-found results are not charged.",
      networks: [config.paymentNetwork, ...(config.payToBase ? [config.baseCaip2] : [])],
      freeRoutes: {
        verdict: `${config.publicBaseUrl}/agent/token/{mint}/verdict`,
        quoteCheck: `${config.publicBaseUrl}/agent/quote-check`,
      },
      docs: `${config.publicBaseUrl}/llms.txt`,
    },
  });
}

export function buildRoutes(config) {
  const accept = (price) => {
    const options = [{ scheme: "exact", price, network: config.caip2, payTo: config.payTo, maxTimeoutSeconds: 120 }];
    if (config.payToBase) options.push({ scheme: "exact", price, network: config.baseCaip2, payTo: config.payToBase, maxTimeoutSeconds: 120 });
    return options;
  };
  const meta = {
    mimeType: "application/json",
    serviceName: SERVICE_NAME,
    tags: SERVICE_TAGS,
    iconUrl: `${config.publicBaseUrl}/icon.png`,
    unpaidResponseBody: unpaidBody(config),
  };
  return {
    "GET /v1/tx/:signature/explain": {
      ...meta,
      accepts: accept(config.priceTx),
      description:
        "Explain a Solana transaction in plain English and structured JSON: type (swap, transfer, mint...), who paid what, net balance changes, programs used, fee and status. Not charged if the transaction is not found.",
      mimeType: "application/json",
      extensions: declareDiscoveryExtension({
        pathParams: { signature: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW" },
        pathParamsSchema: {
          type: "object",
          properties: { signature: { type: "string", description: "Base58 transaction signature" } },
          required: ["signature"],
        },
        output: { example: TX_EXAMPLE },
      }),
    },
    "GET /v1/token/:mint/check": {
      ...meta,
      accepts: accept(config.priceToken),
      description:
        "Pre-trade safety check for a Solana token mint: mint and freeze authority, Token-2022 risk extensions, metadata mutability, top-holder concentration, age, and a 0-100 risk score with flags. On-chain facts only, not advice.",
      mimeType: "application/json",
      extensions: declareDiscoveryExtension({
        pathParams: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
        pathParamsSchema: {
          type: "object",
          properties: { mint: { type: "string", description: "Base58 token mint address" } },
          required: ["mint"],
        },
        output: { example: TOKEN_EXAMPLE },
      }),
    },
  };
}

// ---- app -----------------------------------------------------------------

export function createApp(config, { rpc, facilitatorClient, fetchImpl, syncFacilitatorOnStart = true } = {}) {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  const dataRpc = rpc ?? createRpc(config.dataRpcUrl);
  const service = createService(dataRpc);
  const routes = buildRoutes(config);

  // Free: health, service description for agents and humans.
  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.get("/", (_req, res) => res.json(serviceInfo(config)));
  app.get("/llms.txt", (_req, res) => res.type("text/plain").send(llmsTxt(config)));
  app.get("/openapi.json", (_req, res) => res.json(openApi(config)));
  app.get("/icon.png", (_req, res) => res.sendFile(path.join(__dirname, "..", "public", "icon.png")));

  // Validation of paid calls runs before the paywall (see validateParam).
  app.get("/v1/tx/:signature/explain", validateParam("signature", SIGNATURE_RE, "transaction signature"));
  app.get("/v1/token/:mint/check", validateParam("mint", ADDRESS_RE, "mint address"));
  app.use("/v1", rateLimiter({ limit: config.paidLimitPerMinute, windowMs: 60_000 }));

  if (!config.devFree) {
    const facilitator = facilitatorClient ?? new HTTPFacilitatorClient({ url: config.facilitatorUrl });
    const server = new x402ResourceServer(facilitator).register(config.caip2, new ExactSvmScheme());
    if (config.payToBase) server.register(config.baseCaip2, new ExactEvmScheme());
    app.use(paymentMiddleware(routes, server, undefined, undefined, syncFacilitatorOnStart));
  } else {
    console.warn("[preflight] DEV_FREE=1: paywall is OFF. Never run this way in public.");
  }

  // Paid handlers (reached only after a verified payment, or in DEV_FREE mode).
  app.get("/v1/tx/:signature/explain", async (req, res) => {
    try {
      const out = await service.explain(req.params.signature);
      if (!out) return res.status(404).json({ error: "not_found", message: "Transaction not found on this cluster. You were not charged." });
      res.json(out);
    } catch (err) {
      sendError(res, err);
    }
  });
  app.get("/v1/token/:mint/check", async (req, res) => {
    try {
      const out = await service.token(req.params.mint);
      if (!out.found) return res.status(404).json({ error: "not_found", message: `${out.error} You were not charged.` });
      res.json(out);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Free, rate-limited demo for humans and hackathon judges. Adds CoinGecko market context, with attribution.
  const demoLimit = rateLimiter({ limit: config.demoLimitPerHour, windowMs: 3_600_000 });
  app.use("/demo", express.static(path.join(__dirname, "..", "public")));
  // Free preflight agent routes. They combine Solana on-chain facts with Coingecko onchain data,
  // so they are never paywalled: Coingecko data is not resold. Shared hourly limit with the demo.
  async function agentToken(mint) {
    const check = await service.token(mint);
    if (!check.found) return { status: 404, body: { error: "not_found", message: check.error } };
    const coingecko = await fetchOnchainToken(mint, config, fetchImpl).catch(() => ({
      attribution: COINGECKO_ATTRIBUTION,
      available: false,
    }));
    return { status: 200, body: { verdict: buildVerdict(check, coingecko), check, coingecko } };
  }
  async function agentTxPriceCheck(explained, maxLossPercent) {
    if (!explained || explained.type !== "swap") return null;
    const legs = swapLegs(explained);
    if (!legs) return null;
    const prices = await fetchOnchainPrices([priceMint(legs.sell), priceMint(legs.buy)], config, fetchImpl).catch(() => null);
    if (!prices) return null;
    return {
      ...checkQuote({ ...legs, maxLossPercent }, prices),
      note: "Compared with Coingecko prices now, not at the time of the swap.",
      attribution: COINGECKO_ATTRIBUTION,
    };
  }
  const maxLoss = (q) => {
    const n = Number(q);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : DEFAULT_MAX_LOSS_PERCENT;
  };

  app.get("/agent/token/:mint/verdict", demoLimit, validateParam("mint", ADDRESS_RE, "mint address"), async (req, res) => {
    try {
      const out = await agentToken(req.params.mint);
      res.status(out.status).json(out.body);
    } catch (err) {
      sendError(res, err);
    }
  });
  app.get("/agent/quote-check", demoLimit, async (req, res) => {
    const { sell, buy } = req.query;
    const sellAmount = Number(req.query.sellAmount);
    const buyAmount = Number(req.query.buyAmount);
    const okMint = (m) => m === "SOL" || ADDRESS_RE.test(String(m ?? ""));
    if (!okMint(sell) || !okMint(buy) || !(sellAmount > 0) || !(buyAmount > 0))
      return res.status(400).json({ error: "bad_request", message: "Need sell, sellAmount, buy, buyAmount (mint addresses or SOL, positive amounts)." });
    try {
      const out = await quoteCheck({ sell, sellAmount, buy, buyAmount, maxLossPercent: req.query.maxLossPercent });
      if (out.error) return res.status(503).json(out);
      res.json(out);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Remote MCP server (Streamable HTTP, stateless) with the free tools, so agents can add Preflight
  // from MCP directories without a wallet. Paid tools need a wallet, so they live in the local
  // stdio server (bin/preflight-mcp.js), which pays over x402 with the user's own key.
  async function quoteCheck({ sell, sellAmount, buy, buyAmount, maxLossPercent }) {
    const prices = await fetchOnchainPrices([priceMint(sell), priceMint(buy)], config, fetchImpl);
    if (!prices) return { error: "coingecko_not_configured" };
    return { ...checkQuote({ sell, sellAmount, buy, buyAmount, maxLossPercent: maxLoss(maxLossPercent) }, prices), attribution: COINGECKO_ATTRIBUTION };
  }
  const mintOrSol = z.string().refine((m) => m === "SOL" || ADDRESS_RE.test(m), "a Solana mint address or SOL");
  function buildMcpServer() {
    const mcp = new McpServer({ name: "solana-preflight", version: "0.2.0" });
    const asText = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
    mcp.registerTool(
      "token_verdict",
      {
        title: "Solana token verdict (free)",
        description:
          "Before buying a Solana token, get proceed / caution / avoid with reasons from on-chain facts (authorities, holders, age) and Coingecko onchain market data (liquidity, pools, trust score). Not financial advice.",
        inputSchema: { mint: z.string().regex(ADDRESS_RE).describe("Token mint address on Solana mainnet") },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async ({ mint }) => {
        const out = await agentToken(mint);
        return asText(out.body);
      },
    );
    mcp.registerTool(
      "quote_check",
      {
        title: "Swap quote check (free)",
        description:
          "Before signing a Solana swap, compare what you give and what you get at Coingecko onchain prices. Returns allow or block and the percentage worse than market.",
        inputSchema: {
          sell: mintOrSol.describe("Mint you give, or SOL"),
          sellAmount: z.number().positive().describe("Amount you give, in whole tokens"),
          buy: mintOrSol.describe("Mint you get, or SOL"),
          buyAmount: z.number().positive().describe("Amount you get, in whole tokens"),
          maxLossPercent: z.number().min(0).max(100).optional().describe("Block above this loss vs market (default 3)"),
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async (args) => asText(await quoteCheck(args)),
    );
    mcp.registerTool(
      "paid_endpoints",
      {
        title: "Paid x402 endpoints",
        description:
          "List the pay-per-call endpoints (on-chain token safety check, transaction explainer), their USDC prices and how to pay over x402. Use the local MCP server or any x402 client to call them.",
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      async () => asText({ ...serviceInfo(config), localMcp: "npx -y github:kake4ever/solana-preflight-api (set PREFLIGHT_KEYPAIR_FILE to pay)" }),
    );
    return mcp;
  }
  app.post("/mcp", demoLimit, express.json({ limit: "100kb" }), async (req, res) => {
    const mcp = buildMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[preflight] mcp", err?.message ?? err);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });
  const mcpMethodNotAllowed = (_req, res) =>
    res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. POST JSON-RPC to /mcp." }, id: null });
  app.get("/mcp", mcpMethodNotAllowed);
  app.delete("/mcp", mcpMethodNotAllowed);

  app.get("/demo/api/tx/:signature", demoLimit, validateParam("signature", SIGNATURE_RE, "transaction signature"), async (req, res) => {
    try {
      const out = await service.explain(req.params.signature);
      if (!out) return res.status(404).json({ error: "not_found" });
      const priceCheck = await agentTxPriceCheck(out, DEFAULT_MAX_LOSS_PERCENT).catch(() => null);
      res.json({ ...out, priceCheck });
    } catch (err) {
      sendError(res, err);
    }
  });
  app.get("/demo/api/token/:mint", demoLimit, validateParam("mint", ADDRESS_RE, "mint address"), async (req, res) => {
    try {
      const out = await agentToken(req.params.mint);
      res.status(out.status).json(out.body);
    } catch (err) {
      sendError(res, err);
    }
  });

  return app;
}

// ---- descriptions --------------------------------------------------------

function paymentOptions(config) {
  const opts = [{ network: config.caip2, networkName: config.paymentNetwork, asset: "USDC", payTo: config.devFree ? null : config.payTo }];
  if (config.payToBase) opts.push({ network: config.baseCaip2, networkName: config.paymentNetwork === "solana-mainnet" ? "base" : "base-sepolia", asset: "USDC", payTo: config.payToBase });
  return opts;
}

function serviceInfo(config) {
  return {
    name: "Solana Preflight API",
    description: "Pay-per-call Solana transaction explainer and token safety check for AI agents. Pay with USDC over x402.",
    payment: {
      protocol: "x402 v2",
      network: config.caip2,
      networkName: config.paymentNetwork,
      asset: "USDC",
      payTo: config.devFree ? null : config.payTo,
      options: paymentOptions(config),
    },
    endpoints: [
      { method: "GET", path: "/v1/tx/{signature}/explain", price: config.priceTx },
      { method: "GET", path: "/v1/token/{mint}/check", price: config.priceToken },
    ],
    chargedOnlyOnSuccess: true,
    docs: { openapi: `${config.publicBaseUrl}/openapi.json`, llms: `${config.publicBaseUrl}/llms.txt`, demo: `${config.publicBaseUrl}/demo/` },
    mcp: {
      remote: `${config.publicBaseUrl}/mcp`,
      remoteTools: ["token_verdict", "quote_check", "paid_endpoints"],
      local: "npx -y github:kake4ever/solana-preflight-api",
      localPaidTools: ["token_check", "explain_transaction"],
    },
    disclaimer: DISCLAIMER,
  };
}

function llmsTxt(config) {
  return `# Solana Preflight API

> Pay-per-call tools for AI agents working on Solana. Payment: x402 v2, USDC on ${config.paymentNetwork} (${config.caip2})${config.payToBase ? ` or on Base (${config.baseCaip2})` : ""}. No API key or account.

## Endpoints
- GET ${config.publicBaseUrl}/v1/tx/{signature}/explain (${config.priceTx}): plain-English and JSON explanation of a transaction: type, net balance changes, programs, fee, status.
- GET ${config.publicBaseUrl}/v1/token/{mint}/check (${config.priceToken}): token safety facts and a 0-100 risk score: authorities, Token-2022 extensions, holder concentration, age.

## Free preflight agent (Solana on-chain + Coingecko onchain data, rate-limited, not paywalled)
- GET ${config.publicBaseUrl}/agent/token/{mint}/verdict: proceed / caution / avoid, with every reason tagged by source (Solana on-chain or Coingecko) and the figure behind it. Uses Coingecko liquidity, pools, GT score, holder distribution and honeypot data. Data by Coingecko API.
- GET ${config.publicBaseUrl}/agent/quote-check?sell={mint|SOL}&sellAmount=&buy={mint|SOL}&buyAmount=&maxLossPercent=3: allow or block a swap quote by comparing both sides with Coingecko onchain prices. Data by Coingecko API.

## MCP
- Remote MCP server (Streamable HTTP, free tools token_verdict and quote_check): ${config.publicBaseUrl}/mcp
- Local MCP server with the paid tools, paying from your own Solana wallet: npx -y github:kake4ever/solana-preflight-api (set PREFLIGHT_KEYPAIR_FILE)

## How to pay
Call the endpoint. You get HTTP 402 with payment requirements. Sign the USDC payment with an x402 client (for example @x402/fetch with an SVM signer) and retry with the PAYMENT-SIGNATURE header.
You are not charged when the request fails (4xx/5xx), including transaction or mint not found.

## Notes
${DISCLAIMER}
`;
}

const EXAMPLE_SIGNATURE = "6qTmumstLLdtHWg7CnbrawL4PVpzLpvktvQyfUQAxnNgRSUsPc18ofYY9crzxktxJWNWs8etw1toKWbdbt5NgjY";
const EXAMPLE_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

// "$0.02" -> "0.020000" (decimal USD, as x-payment-info expects)
function usdAmount(price) {
  return Number(String(price).replace(/[^0-9.]/g, "")).toFixed(6);
}

function openApi(config) {
  const p402 = { description: "Payment Required (x402). See the PAYMENT-REQUIRED header." };
  const json = (description, schema = { type: "object" }) => ({ description, content: { "application/json": { schema } } });
  const paid = (price) =>
    config.devFree ? {} : { "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: usdAmount(price) }, protocols: [{ x402: {} }] } };
  return {
    openapi: "3.1.0",
    info: {
      title: "Solana Preflight API",
      version: "0.2.0",
      description: serviceInfo(config).description,
      ...(config.contactEmail ? { contact: { email: config.contactEmail } } : {}),
      "x-agentcash-guidance": { llmsTxtUrl: `${config.publicBaseUrl}/llms.txt` },
      "x-guidance":
        "Before an agent buys a Solana token or signs a swap, call GET /agent/token/{mint}/verdict (free) for proceed, caution or avoid with reasons, " +
        "and GET /agent/quote-check (free) to compare a swap quote with market prices. Paid routes over x402 (USDC on Solana): " +
        `GET /v1/token/{mint}/check (${config.priceToken}) returns the on-chain token safety check; ` +
        `GET /v1/tx/{signature}/explain (${config.priceTx}) explains what a confirmed transaction did. ` +
        "Bad input is rejected before payment and a not-found result is not charged.",
    },
    servers: [{ url: config.publicBaseUrl }],
    paths: {
      "/v1/tx/{signature}/explain": {
        get: {
          operationId: "explainTransaction",
          summary: `Explain a Solana transaction (${config.priceTx} via x402)`,
          tags: ["Paid"],
          ...paid(config.priceTx),
          parameters: [
            {
              name: "signature",
              in: "path",
              required: true,
              description: "Base58 transaction signature (mainnet)",
              schema: { type: "string", minLength: 64, maxLength: 90, example: EXAMPLE_SIGNATURE },
              example: EXAMPLE_SIGNATURE,
            },
          ],
          responses: {
            200: json("Plain-English summary plus balance changes, programs and transfers"),
            400: { description: "Bad signature, not charged" },
            402: p402,
            404: { description: "Not found, not charged" },
          },
        },
      },
      "/v1/token/{mint}/check": {
        get: {
          operationId: "checkToken",
          summary: `Token safety check (${config.priceToken} via x402)`,
          tags: ["Paid"],
          ...paid(config.priceToken),
          parameters: [
            {
              name: "mint",
              in: "path",
              required: true,
              description: "Token mint address (mainnet)",
              schema: { type: "string", minLength: 32, maxLength: 44, example: EXAMPLE_MINT },
              example: EXAMPLE_MINT,
            },
          ],
          responses: {
            200: json("Mint and freeze authority, Token-2022 extensions, metadata, holders, age and risk flags"),
            400: { description: "Bad mint, not charged" },
            402: p402,
            404: { description: "Not a mint, not charged" },
          },
        },
      },
      "/agent/token/{mint}/verdict": {
        get: {
          operationId: "tokenVerdict",
          summary: "Free preflight verdict: proceed, caution or avoid, from Solana on-chain facts plus Coingecko onchain data (Data by Coingecko API)",
          tags: ["Free"],
          security: [],
          parameters: [
            { name: "mint", in: "path", required: true, schema: { type: "string", example: EXAMPLE_MINT }, example: EXAMPLE_MINT },
          ],
          responses: {
            200: json("Verdict, on-chain check and Coingecko data"),
            404: { description: "Not a mint" },
            429: { description: "Rate limited" },
          },
        },
      },
      "/agent/quote-check": {
        get: {
          operationId: "quoteCheck",
          summary: "Free swap quote check against Coingecko onchain prices: allow or block (Data by Coingecko API)",
          description: `Example: ${config.publicBaseUrl}/agent/quote-check?sell=SOL&sellAmount=1&buy=${EXAMPLE_MINT}&buyAmount=150&maxLossPercent=3`,
          tags: ["Free"],
          security: [],
          parameters: [
            {
              name: "sell",
              in: "query",
              required: true,
              description: "Token you give: a Solana mint address, or the literal SOL. Symbols other than SOL are not accepted.",
              schema: { type: "string", example: "SOL" },
              example: "SOL",
            },
            {
              name: "sellAmount",
              in: "query",
              required: true,
              description: "Amount you give, in whole tokens (UI amount, e.g. 1.5), not base units.",
              schema: { type: "number", exclusiveMinimum: 0, example: 1 },
              example: 1,
            },
            {
              name: "buy",
              in: "query",
              required: true,
              description: "Token you get: a Solana mint address, or the literal SOL.",
              schema: { type: "string", example: EXAMPLE_MINT },
              example: EXAMPLE_MINT,
            },
            {
              name: "buyAmount",
              in: "query",
              required: true,
              description: "Amount you get from the quote, in whole tokens (UI amount), not base units.",
              schema: { type: "number", exclusiveMinimum: 0, example: 150 },
              example: 150,
            },
            {
              name: "maxLossPercent",
              in: "query",
              required: false,
              description: "Block the quote when it is worse than market by more than this percent. 0 to 100, default 3.",
              schema: { type: "number", minimum: 0, maximum: 100, default: 3, example: 3 },
            },
          ],
          responses: {
            200: json("Decision and USD values"),
            400: { description: "Bad input" },
            429: { description: "Rate limited" },
          },
        },
      },
    },
  };
}

// ---- main ----------------------------------------------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const config = loadConfig();
  const app = createApp(config);
  app.listen(config.port, () => {
    console.log(`[preflight] listening on :${config.port}`);
    console.log(`[preflight] payments: ${config.devFree ? "OFF (DEV_FREE)" : `${config.paymentNetwork} via ${config.facilitatorUrl} to ${config.payTo}`}`);
    console.log(`[preflight] data RPC: ${config.dataRpcUrl.split(",").map((u) => { try { return new URL(u.trim()).host; } catch { return "?"; } }).join(", ")}`);
  });
}
