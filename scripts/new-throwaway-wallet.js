// Makes a new throwaway Solana wallet for test payments and prints its public address.
//
//   node scripts/new-throwaway-wallet.js ./throwaway.json
//
// The file holds the SECRET key (Solana CLI format, JSON array of 64 numbers). Keep only a few cents
// of USDC in this wallet, never commit the file, and delete it when you are done.

import { generateKeyPairSync } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const out = process.argv[2];
if (!out) {
  console.error("Usage: node scripts/new-throwaway-wallet.js <file.json>");
  process.exit(1);
}
if (existsSync(out)) {
  console.error(`${out} already exists. Refusing to overwrite a key file.`);
  process.exit(1);
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let s = "";
  while (n > 0n) {
    s = ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const secret = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
writeFileSync(out, JSON.stringify([...secret, ...pub]), { mode: 0o600 });
console.log(`Saved ${out} (secret key: keep it private).`);
console.log(`Public address: ${base58(pub)}`);
console.log("Send it about 0.10 USDC on the Solana network. It needs no SOL: the facilitator pays the fee.");
