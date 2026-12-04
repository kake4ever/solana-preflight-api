// Test fixtures shaped like Solana JSON-RPC jsonParsed responses. Addresses are random but valid base58.
import { randomBytes } from "node:crypto";
import { encodeBase58 } from "../src/token-check.js";

export const addr = () => encodeBase58(randomBytes(32));
export const sig = () => encodeBase58(randomBytes(64));

export const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const RAY = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
export const SYS = "11111111111111111111111111111111";
export const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const CB = "ComputeBudget111111111111111111111111111111";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const WSOL = "So11111111111111111111111111111111111111112";

const key = (pubkey, signer = false, writable = true) => ({ pubkey, signer, writable, source: "transaction" });
const tb = (accountIndex, mint, owner, amount, decimals) => ({
  accountIndex,
  mint,
  owner,
  programId: TOKEN,
  uiTokenAmount: { amount: String(amount), decimals, uiAmountString: String(amount) },
});

// Wallet swaps 1.5 SOL (via a temporary wSOL account) for 200 USDC through Jupiter + Raydium.
export function swapTx(wallet = addr()) {
  const wsolAcct = addr();
  const usdcAcct = addr();
  const pool = addr();
  const poolWsol = addr();
  const poolUsdc = addr();
  const fee = 5000;
  return {
    slot: 300000000,
    blockTime: 1764720000,
    meta: {
      err: null,
      fee,
      computeUnitsConsumed: 120000,
      // wallet: pays 1.5 SOL into wSOL account + fee; wSOL account is closed at the end (net 0 for it).
      preBalances: [10_000_000_000, 0, 2_039_280, 1, 1, 1, 1, 1],
      postBalances: [10_000_000_000 - 1_500_000_000 - fee, 0, 2_039_280, 1, 1, 1, 1, 1],
      preTokenBalances: [tb(2, USDC, wallet, 0, 6), tb(4, WSOL, pool, 900_000_000_000, 9), tb(5, USDC, pool, 500_000_000_000, 6)],
      postTokenBalances: [
        tb(2, USDC, wallet, 200_000_000, 6),
        tb(4, WSOL, pool, 901_500_000_000, 9),
        tb(5, USDC, pool, 499_800_000_000, 6),
      ],
      innerInstructions: [
        {
          index: 1,
          instructions: [
            { programId: RAY, accounts: [], data: "x" },
            {
              program: "spl-token",
              programId: TOKEN,
              parsed: { type: "transfer", info: { source: wsolAcct, destination: poolWsol, authority: wallet, amount: "1500000000" } },
            },
            {
              program: "spl-token",
              programId: TOKEN,
              parsed: { type: "transfer", info: { source: poolUsdc, destination: usdcAcct, authority: pool, amount: "200000000" } },
            },
          ],
        },
      ],
      logMessages: [],
    },
    transaction: {
      signatures: [sig()],
      message: {
        accountKeys: [key(wallet, true), key(wsolAcct), key(usdcAcct), key(pool, false, false), key(poolWsol), key(poolUsdc), key(JUP, false, false), key(RAY, false, false)],
        instructions: [
          { programId: CB, accounts: [], data: "x" },
          { programId: JUP, accounts: [], data: "x" },
        ],
      },
    },
    version: 0,
  };
}

export function solTransferTx(from = addr(), to = addr(), failed = false) {
  const fee = 5000;
  const amt = 250_000_000;
  return {
    slot: 1,
    blockTime: 1764720000,
    meta: {
      err: failed ? { InstructionError: [0, { Custom: 1 }] } : null,
      fee,
      preBalances: [1_000_000_000, 0, 1],
      postBalances: failed ? [1_000_000_000 - fee, 0, 1] : [1_000_000_000 - amt - fee, amt, 1],
      preTokenBalances: [],
      postTokenBalances: [],
      innerInstructions: [],
    },
    transaction: {
      signatures: [sig()],
      message: {
        accountKeys: [key(from, true), key(to), key(SYS, false, false)],
        instructions: [{ program: "system", programId: SYS, parsed: { type: "transfer", info: { source: from, destination: to, lamports: amt } } }],
      },
    },
  };
}

// Build a Metaplex metadata account buffer.
export function metaplexBuffer({ name = "Test", symbol = "TST", uri = "https://x", isMutable = false } = {}) {
  const str = (s) => {
    const b = Buffer.alloc(4 + 32);
    b.writeUInt32LE(32, 0);
    Buffer.from(s).copy(b, 4);
    return b;
  };
  return Buffer.concat([
    Buffer.from([4]),
    randomBytes(32),
    randomBytes(32),
    str(name),
    str(symbol),
    Buffer.concat([Buffer.from([200, 0, 0, 0]), Buffer.alloc(200)]),
    Buffer.from([0, 0]),
    Buffer.from([1]),
    Buffer.from([1, 0, 0, 0]),
    randomBytes(32),
    Buffer.from([1, 100]),
    Buffer.from([1]),
    Buffer.from([isMutable ? 1 : 0]),
  ]);
}

// A fake RPC that answers from a table of accounts and canned responses.
export function fakeRpc({ txs = {}, accounts = {}, largest = {}, signatures = {} } = {}) {
  const calls = [];
  return {
    calls,
    async getTransaction(s) {
      calls.push(["getTransaction", s]);
      return txs[s] ?? null;
    },
    async getAccountInfo(a) {
      calls.push(["getAccountInfo", a]);
      return { value: accounts[a] ?? null };
    },
    async getMultipleAccounts(list) {
      calls.push(["getMultipleAccounts", list.length]);
      return { value: list.map((a) => accounts[a] ?? null) };
    },
    async getTokenLargestAccounts(m) {
      return { value: largest[m] ?? [] };
    },
    async getSignaturesForAddress(a) {
      return signatures[a] ?? [];
    },
  };
}

export function mintAccount({ program = TOKEN, mintAuthority = null, freezeAuthority = null, supply = "1000000000000", decimals = 6, extensions } = {}) {
  return {
    owner: program,
    data: { parsed: { type: "mint", info: { mintAuthority, freezeAuthority, supply, decimals, isInitialized: true, ...(extensions ? { extensions } : {}) } } },
  };
}

export function tokenAccount(owner, mint) {
  return { owner: TOKEN, data: { parsed: { type: "account", info: { owner, mint } } } };
}

export const walletAccount = () => ({ owner: SYS, data: ["", "base64"] });
