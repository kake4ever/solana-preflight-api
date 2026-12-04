// Acts as a buyer agent: calls a paid endpoint, pays with devnet USDC via x402, prints the result.
// Use a THROWAWAY devnet test wallet only. Never point this at a wallet that holds real money.
//
//   BUYER_KEYPAIR_FILE=./devnet-buyer.json node scripts/try-paid-call.js http://localhost:4021/v1/token/<mint>/check
//
// devnet-buyer.json is a Solana CLI keypair file (JSON array of 64 numbers), e.g. made with
// `solana-keygen new -o devnet-buyer.json`. Fund it with devnet SOL and devnet USDC from public faucets.

import { readFileSync } from "node:fs";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { toClientSvmSigner } from "@x402/svm";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";

const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const MAX_ATOMIC = 100_000n; // refuse to pay more than $0.10 per call

const url = process.argv[2];
const keyFile = process.env.BUYER_KEYPAIR_FILE;
if (!url || !keyFile) {
  console.error("Usage: BUYER_KEYPAIR_FILE=./devnet-buyer.json node scripts/try-paid-call.js <url>");
  process.exit(1);
}

const bytes = Uint8Array.from(JSON.parse(readFileSync(keyFile, "utf8")));
const signer = toClientSvmSigner(await createKeyPairSignerFromBytes(bytes));

const payFetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: DEVNET, client: new ExactSvmScheme(signer) }],
  // Only ever pick a devnet requirement, and never above the cap.
  paymentRequirementsSelector: (_version, accepts) => {
    const ok = accepts.find((r) => r.network === DEVNET && BigInt(r.amount) <= MAX_ATOMIC);
    if (!ok) throw new Error("No devnet payment option under $0.10. Refusing to pay.");
    return ok;
  },
});

const res = await payFetch(url);
console.log("HTTP", res.status);
const receipt = res.headers.get("payment-response");
if (receipt) console.log("Payment receipt:", decodePaymentResponseHeader(receipt));
console.log(JSON.stringify(await res.json(), null, 2));
