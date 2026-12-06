// Acts as a buyer agent: calls a paid endpoint, pays with USDC via x402, prints the result and the receipt.
//
// Devnet (default, test USDC, no real money):
//   BUYER_KEYPAIR_FILE=./devnet-buyer.json node scripts/try-paid-call.js http://localhost:4021/v1/token/<mint>/check
//
// Mainnet (REAL USDC, refuses anything above $0.05 per call). Use a throwaway wallet that holds
// only a few cents of USDC; the facilitator pays the network fee, so it needs no SOL:
//   BUYER_KEYPAIR_FILE=./throwaway.json node scripts/try-paid-call.js --mainnet https://preflight.axeldren.com/v1/token/<mint>/check
//
// The keypair file is a Solana CLI keypair (JSON array of 64 numbers), e.g. `solana-keygen new -o throwaway.json`.
// Never point this at a wallet that holds real money, and never commit the file.

import { readFileSync } from "node:fs";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { toClientSvmSigner } from "@x402/svm";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";

const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

const args = process.argv.slice(2);
const mainnet = args.includes("--mainnet");
const url = args.find((a) => !a.startsWith("--"));
const NETWORK = mainnet ? MAINNET : DEVNET;
const MAX_ATOMIC = mainnet ? 50_000n : 100_000n; // refuse to pay more than $0.05 (mainnet) / $0.10 (devnet) per call
const keyFile = process.env.BUYER_KEYPAIR_FILE;
if (!url || !keyFile) {
  console.error("Usage: BUYER_KEYPAIR_FILE=./wallet.json node scripts/try-paid-call.js [--mainnet] <url>");
  process.exit(1);
}
console.log(`Network: ${mainnet ? "Solana MAINNET (real USDC)" : "Solana devnet (test USDC)"}`);

const bytes = Uint8Array.from(JSON.parse(readFileSync(keyFile, "utf8")));
const signer = toClientSvmSigner(await createKeyPairSignerFromBytes(bytes));

const payFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: NETWORK, client: new ExactSvmScheme(signer) }],
  // Only ever pick the chosen network, and never above the cap.
  paymentRequirementsSelector: (_version, accepts) => {
    const ok = accepts.find((r) => r.network === NETWORK && BigInt(r.amount) <= MAX_ATOMIC);
    if (!ok) throw new Error(`No ${mainnet ? "mainnet" : "devnet"} payment option at or under the cap. Refusing to pay.`);
    return ok;
  },
});

const res = await payFetch(url);
console.log("HTTP", res.status);
const receipt = res.headers.get("payment-response");
if (receipt) console.log("Payment receipt:", decodePaymentResponseHeader(receipt));
console.log(JSON.stringify(await res.json(), null, 2));
