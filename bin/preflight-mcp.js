#!/usr/bin/env node
// Local MCP server (stdio) for Solana Preflight.
//
// Free tools work with no setup. Paid tools pay per call in USDC on Solana mainnet over x402,
// from a wallet YOU control: set PREFLIGHT_KEYPAIR_FILE to a Solana CLI keypair file (JSON array
// of 64 numbers) holding a little USDC. Use a dedicated low-balance wallet, never your main one.
// The facilitator pays the network fee, so the wallet needs USDC only.
//
//   claude mcp add solana-preflight -e PREFLIGHT_KEYPAIR_FILE=/path/agent-wallet.json -- npx -y github:kake4ever/solana-preflight-api
//
// Settings (environment):
//   PREFLIGHT_URL            API base URL (default https://preflight.axeldren.com)
//   PREFLIGHT_KEYPAIR_FILE   keypair file for paid tools (optional; without it paid tools explain how to enable them)
//   PREFLIGHT_MAX_USD        refuse any single payment above this (default 0.05)

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE = (process.env.PREFLIGHT_URL ?? "https://preflight.axeldren.com").replace(/\/$/, "");
const MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const MAX_USD = Number(process.env.PREFLIGHT_MAX_USD ?? "0.05");
const MAX_ATOMIC = BigInt(Math.round((Number.isFinite(MAX_USD) && MAX_USD > 0 ? MAX_USD : 0.05) * 1e6)); // USDC has 6 decimals
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

let payFetchPromise = null;
async function payFetch() {
  const keyFile = process.env.PREFLIGHT_KEYPAIR_FILE;
  if (!keyFile) return null;
  payFetchPromise ??= (async () => {
    const [{ createKeyPairSignerFromBytes }, { toClientSvmSigner }, { ExactSvmScheme }, { wrapFetchWithPaymentFromConfig }] = await Promise.all([
      import("@solana/kit"),
      import("@x402/svm"),
      import("@x402/svm/exact/client"),
      import("@x402/fetch"),
    ]);
    const bytes = Uint8Array.from(JSON.parse(readFileSync(keyFile, "utf8")));
    const signer = toClientSvmSigner(await createKeyPairSignerFromBytes(bytes));
    return wrapFetchWithPaymentFromConfig(fetch, {
      schemes: [{ network: MAINNET, client: new ExactSvmScheme(signer) }],
      paymentRequirementsSelector: (_version, accepts) => {
        const ok = accepts.find((r) => r.network === MAINNET && BigInt(r.amount) <= MAX_ATOMIC);
        if (!ok) throw new Error(`No Solana mainnet price at or under $${MAX_USD}. Refusing to pay.`);
        return ok;
      },
    });
  })();
  return payFetchPromise;
}

const text = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: "text", text: msg }] });

async function getJson(url, f = fetch) {
  const res = await f(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(90_000) });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, receipt: res.headers.get("payment-response") };
}

const NO_WALLET =
  "Paid tools are off: set PREFLIGHT_KEYPAIR_FILE to a Solana keypair file holding a little USDC (a dedicated low-balance wallet). " +
  `Each call costs $0.01-$0.02 in USDC on Solana mainnet; payments above $${MAX_USD} are refused.`;

const server = new McpServer({ name: "solana-preflight", version: "0.2.0" });

server.registerTool(
  "token_verdict",
  {
    title: "Solana token verdict (free)",
    description:
      "Before buying a Solana token, get proceed / caution / avoid with reasons from on-chain facts and Coingecko onchain market data. Free, rate-limited. Not financial advice.",
    inputSchema: { mint: z.string().regex(ADDRESS_RE).describe("Token mint address on Solana mainnet") },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ mint }) => {
    const { status, body } = await getJson(`${BASE}/agent/token/${mint}/verdict`);
    return status === 200 ? text(body) : fail(`HTTP ${status}: ${JSON.stringify(body)}`);
  },
);

server.registerTool(
  "quote_check",
  {
    title: "Swap quote check (free)",
    description: "Before signing a Solana swap, compare both sides with Coingecko onchain prices. Returns allow or block. Free, rate-limited.",
    inputSchema: {
      sell: z.string().describe("Mint you give, or SOL"),
      sellAmount: z.number().positive(),
      buy: z.string().describe("Mint you get, or SOL"),
      buyAmount: z.number().positive(),
      maxLossPercent: z.number().min(0).max(100).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ sell, sellAmount, buy, buyAmount, maxLossPercent }) => {
    const q = new URLSearchParams({ sell, sellAmount: String(sellAmount), buy, buyAmount: String(buyAmount) });
    if (maxLossPercent !== undefined) q.set("maxLossPercent", String(maxLossPercent));
    const { status, body } = await getJson(`${BASE}/agent/quote-check?${q}`);
    return status === 200 ? text(body) : fail(`HTTP ${status}: ${JSON.stringify(body)}`);
  },
);

async function paid(url) {
  const f = await payFetch();
  if (!f) return fail(NO_WALLET);
  try {
    const { status, body, receipt } = await getJson(url, f);
    if (status !== 200) return fail(`HTTP ${status}: ${JSON.stringify(body)}`);
    return text({ ...body, paid: Boolean(receipt) });
  } catch (err) {
    return fail(`Payment or request failed: ${err?.message ?? err}`);
  }
}

server.registerTool(
  "token_check",
  {
    title: "Solana token safety check ($0.01)",
    description:
      "On-chain safety facts for a Solana token mint: mint and freeze authority, Token-2022 extensions, metadata mutability, top-holder concentration, age, and a 0-100 risk score. Pays $0.01 USDC over x402 from your wallet. Not charged on bad input or not found.",
    inputSchema: { mint: z.string().regex(ADDRESS_RE) },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ mint }) => paid(`${BASE}/v1/token/${mint}/check`),
);

server.registerTool(
  "explain_transaction",
  {
    title: "Explain a Solana transaction ($0.02)",
    description:
      "What a confirmed Solana transaction did, in plain English and JSON: type (swap, transfer, mint), net balance changes, programs, fee, status. Pays $0.02 USDC over x402 from your wallet. Not charged if not found.",
    inputSchema: { signature: z.string().regex(SIGNATURE_RE) },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ signature }) => paid(`${BASE}/v1/tx/${signature}/explain`),
);

await server.connect(new StdioServerTransport());
