# Solana Preflight

A preflight agent for Solana trades: before an AI agent (or a person) buys a token or signs a swap, it checks the token and the quote and answers **proceed, caution or avoid**, with every reason tied to the data behind it.

It combines two sources:

- **Solana on-chain data** read directly over RPC: mint and freeze authority, Token-2022 extensions, metadata, top holders, token age, and what a transaction actually did.
- **Coingecko onchain market data**: DEX liquidity, pools and pool age, GeckoTerminal trust score, holder count and distribution, honeypot flag, developer holding, and live token prices.

Built for the Coingecko API × Superteam **Long Tail** hackathon (AI Agents track). All code in this repository was written during the hackathon, starting 3 Dec 2026.

- Live demo: https://solana-preflight.onrender.com/demo/ (payments on Solana devnet, test USDC)
- Demo video: https://youtu.be/JyT9kXjADm0
- Production API with real payments: https://solana-preflight-mainnet.onrender.com (USDC on Solana mainnet)

![Token verdict: a new token gets AVOID](docs/screenshot-verdict.png)

## What it does

| Route | Price | What an agent gets |
|---|---|---|
| `GET /agent/token/{mint}/verdict` | free, rate-limited | `proceed` / `caution` / `avoid`, each reason tagged `solana` or `coingecko` with its figure, plus the full on-chain check and Coingecko data |
| `GET /agent/quote-check?sell=&sellAmount=&buy=&buyAmount=&maxLossPercent=3` | free, rate-limited | `allow` / `block` for a swap quote, comparing both sides with Coingecko onchain prices |
| `GET /v1/token/{mint}/check` | $0.01 USDC via x402 | on-chain token safety check (no Coingecko data) |
| `GET /v1/tx/{signature}/explain` | $0.02 USDC via x402 | plain-English and JSON explanation of any transaction (no Coingecko data) |

`scripts/preflight-agent.js` is the agent itself: give it a planned swap and it decides on its own whether to go ahead, printing **GO** or **NO-GO** with its reasons and exiting 0 or 1, so a trading bot can gate every swap on it.

```bash
node scripts/preflight-agent.js SOL 1 EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v 40
# Quote check: BLOCK - You give $60.66 and get $40.00 at Coingecko prices: 34.06% worse than market, above the 3% limit.
# DECISION: NO-GO (quote is 34.06% worse than market)
```

## How Coingecko API is used

Coingecko data drives the verdict and the quote decision; it is not decoration.

| Coingecko endpoint | Used for |
|---|---|
| `/onchain/networks/solana/tokens/{address}?include=top_pools` | Liquidity across pools (`total_reserve_in_usd`), 24h volume, FDV, main pool and its creation time. Under $10k liquidity → **avoid**; under $50k → caution; main pool younger than 24h → caution; no pool → caution. |
| `/onchain/networks/solana/tokens/{address}/info` | GeckoTerminal trust score (under 30 → caution), holder count and top-10 share (60%+ → caution), honeypot flag (→ avoid), developer holding (10%+ → caution), launchpad bonding-curve status (→ caution). This also fills the holder picture when public RPC refuses `getTokenLargestAccounts` for large tokens. |
| `/onchain/simple/networks/solana/token_price/{addresses}` | USD price of both sides of a swap, for the quote check and for the "executed vs market" check on an explained swap. |

Every screen and response that shows Coingecko data carries "Data by Coingecko API". Coingecko data is only served on the free, rate-limited agent routes; the paid x402 routes use on-chain data only, so Coingecko data is never resold.

## How Solana is used

- **On-chain data:** reads Solana mainnet over JSON-RPC (parsed transactions, mint accounts, Token-2022 extensions, Metaplex metadata, largest token accounts, signature history). A list of RPC URLs falls back node by node when a public node refuses a method.
- **Payments:** the paid routes use x402 v2 with the official `@x402/*` SDK. An unpaid call gets HTTP 402 with the price in USDC on Solana; the agent signs a USDC transfer, retries and gets the answer. No API key or account. An unpaid call always gets the 402 price first; once a payment is attached, bad input is rejected before the payment is verified, and a not-found result is not settled, so the agent isn't charged for either.
- **Discovery:** paid routes declare x402 Bazaar metadata; `/llms.txt` and `/openapi.json` describe every route for agents.

Two deployments read the same mainnet data:

| Base URL | Payments | Use it for |
|---|---|---|
| https://solana-preflight.onrender.com | Solana devnet, test USDC | trying the x402 flow at no cost (hackathon demo) |
| https://solana-preflight-mainnet.onrender.com | Solana mainnet, real USDC | production agents: $0.01 per token check, $0.02 per transaction explanation |

Both run on a free plan that sleeps when idle, so the first call after a quiet spell can take up to a minute. `GET /` on either one returns the network, price list and receiving address; `/llms.txt` and `/openapi.json` describe every route.

## Use it from an AI agent

**Any x402 client:** call a paid route, read the 402 `PAYMENT-REQUIRED` header, sign the USDC payment and retry. `/llms.txt` and `/openapi.json` describe every route.

**MCP, remote (free tools, no wallet):** add `https://preflight.axeldren.com/mcp` as a Streamable HTTP server. Tools: `token_verdict`, `quote_check`, `paid_endpoints`.

**MCP, local (free and paid tools):** the paid tools pay per call from a wallet you control. Use a dedicated wallet holding a few cents of USDC on Solana; the facilitator pays the network fee, and any single payment above `PREFLIGHT_MAX_USD` (default $0.05) is refused.

```bash
claude mcp add solana-preflight -e PREFLIGHT_KEYPAIR_FILE=/path/to/agent-wallet.json -- npx -y github:kake4ever/solana-preflight-api
```

Tools: `token_verdict` and `quote_check` (free), `token_check` ($0.01) and `explain_transaction` ($0.02).

**Pay on Base instead of Solana (optional):** when the server sets `PAY_TO_BASE`, every paid route also accepts the same price in USDC on Base, so agents with an EVM wallet can pay too.

## Screenshots

| | |
|---|---|
| ![Established token: proceed](docs/screenshot-proceed.png) | ![Swap quote blocked](docs/screenshot-quote.png) |
| ![Swap explained with price check](docs/screenshot-tx.png) | ![x402 payment required](docs/screenshot-402.png) |

## Run it

Requires Node 20+.

```bash
npm ci
npm test               # 44 tests, offline (fake RPC, fake facilitator, fake Coingecko)
cp .env.example .env   # add COINGECKO_API_KEY to enable the Coingecko-based verdict
DEV_FREE=1 npm start   # no paywall, local only; open http://localhost:4021/demo/
```

Set `COINGECKO_API_KEY` and `COINGECKO_PLAN=pro` for a paid or Analyst key (`demo` for a free demo key). Without a key the verdict uses on-chain facts only and says so.

With the paywall on devnet (test USDC, no real money):

```bash
PAY_TO=<your devnet public address> PAYMENT_NETWORK=solana-devnet npm start
curl -i http://localhost:4021/v1/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/check   # HTTP 402
BUYER_KEYPAIR_FILE=./devnet-buyer.json node scripts/try-paid-call.js \
  http://localhost:4021/v1/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/check
```

Run the agent against your local server with `PREFLIGHT_URL=http://localhost:4021 node scripts/preflight-agent.js ...`. See `.env.example` for all settings. Never commit `.env`.

## Layout

```
src/server.js         Express app: free agent routes, x402 paid routes, demo
src/verdict.js        proceed / caution / avoid from Solana + Coingecko facts
src/quote-check.js    swap quote check against Coingecko prices
src/coingecko.js      Coingecko onchain client (token data, token info, prices)
src/token-check.js    on-chain token safety check
src/explain.js        transaction explainer
src/rpc.js            read-only Solana JSON-RPC client with fallback
public/index.html     demo page
scripts/preflight-agent.js   GO / NO-GO agent for a planned swap
scripts/try-paid-call.js     x402 buyer (devnet, or --mainnet with a $0.05 cap)
scripts/new-throwaway-wallet.js  makes a test wallet file for paid calls
bin/preflight-mcp.js         local MCP server (stdio), free and paid tools
test/                 node:test suite
```

Built with AI coding assistance during the hackathon. Vietnamese notes: [README.vi.md](README.vi.md).

Not financial advice. The verdict is a heuristic; "proceed" does not mean a token is safe.
