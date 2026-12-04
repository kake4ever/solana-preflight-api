# Solana Preflight

A pay-per-call safety layer that AI agents use **before** they act on Solana: explain any transaction, or check any token, paid per request in USDC over [x402](https://docs.x402.org).

Built for the Coingecko API × Superteam **Long Tail** hackathon (AI Agents track). All code in this repository was written during the hackathon, starting 3 Dec 2026.

| Endpoint | Default price | Returns |
|---|---|---|
| `GET /v1/tx/{signature}/explain` | $0.02 USDC | Plain-English summary plus JSON: type (swap, transfer, mint, failed…), fee payer's net balance changes, programs used, fee, status |
| `GET /v1/token/{mint}/check` | $0.01 USDC | Mint and freeze authority, risky Token-2022 extensions (permanent delegate, transfer fee, transfer hook, pausable…), metadata mutability, top-holder concentration, token age, and a 0–100 risk score with flags |

## Why

Agents are starting to trade and move money on Solana by themselves. Raw transactions are unreadable to them, and long-tail tokens (outside the top 100) are where most traps are. Solana Preflight gives an agent a cheap, machine-readable answer to "what did this do?" and "is this token a trap?" before it acts.

## How it works

- **Data:** reads Solana mainnet directly over RPC (parsed transactions, mint accounts, Token-2022 extensions, Metaplex metadata, largest token accounts, signature history). Deterministic, no LLM per call.
- **Payment:** x402 v2 with the official `@x402/*` SDK. An unpaid call gets HTTP 402 with the price in USDC on Solana; the agent signs, retries and gets the answer. No API key, no account.
- **Fair billing:** bad input is rejected with 400 before the paywall; an unknown transaction or mint returns 404 and the payment is **not settled**.
- **Discovery:** each paid route declares x402 Bazaar discovery metadata (input and output examples), plus `/llms.txt` and `/openapi.json`.
- **Coingecko API:** the free demo page (`/demo/`) shows Coingecko market data (price, market cap, 24h volume and change) for the token next to its on-chain risk verdict, labelled "Data by Coingecko API". Coingecko data is display-only and never resold through the paid API.

## Run it

Requires Node 20+.

```bash
npm ci
npm test            # 26 tests, offline
DEV_FREE=1 npm start  # no paywall, local only; open http://localhost:4021/demo/
```

With the paywall on devnet (test USDC, no real money):

```bash
PAY_TO=<your devnet public address> PAYMENT_NETWORK=solana-devnet npm start
curl -i http://localhost:4021/v1/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/check   # HTTP 402
BUYER_KEYPAIR_FILE=./devnet-buyer.json node scripts/try-paid-call.js \
  http://localhost:4021/v1/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/check
```

`DATA_RPC_URL` takes one RPC URL or a comma-separated list; a call falls back to the next node when one refuses it (public nodes often block `getTokenLargestAccounts`).

To show Coingecko market data on the demo page, set `COINGECKO_API_KEY` (and `COINGECKO_PLAN=pro` for a paid or Analyst key). See `.env.example` for all settings. Never commit `.env`.

## Layout

```
src/server.js        Express app, x402 paywall, free and demo routes
src/explain.js       transaction explainer
src/token-check.js   token safety check and risk score
src/rpc.js           read-only Solana JSON-RPC client
src/coingecko.js     market context for the demo page
public/index.html    demo page
scripts/try-paid-call.js   devnet buyer agent
test/                node:test suite
deploy/              systemd unit
```

Vietnamese notes: [README.vi.md](README.vi.md).

Not financial advice. The risk score is a heuristic; a low score does not mean a token is safe.
