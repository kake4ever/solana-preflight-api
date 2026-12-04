// Well-known Solana program ids and mints, used to label what a transaction touched.
// Labels are best effort: an unknown program is reported by address only.

export const PROGRAMS = {
  "11111111111111111111111111111111": { name: "System Program", kind: "core" },
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: { name: "SPL Token", kind: "token" },
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: { name: "SPL Token-2022", kind: "token" },
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: { name: "Associated Token Account", kind: "token" },
  ComputeBudget111111111111111111111111111111: { name: "Compute Budget", kind: "core" },
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: { name: "Memo", kind: "core" },
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: { name: "Memo (v1)", kind: "core" },
  Stake11111111111111111111111111111111111111: { name: "Stake Program", kind: "staking" },
  Vote111111111111111111111111111111111111111: { name: "Vote Program", kind: "core" },
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: { name: "Metaplex Token Metadata", kind: "nft" },
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: { name: "Jupiter Aggregator v6", kind: "dex" },
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": { name: "Raydium AMM v4", kind: "dex" },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { name: "Raydium CLMM", kind: "dex" },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { name: "Raydium CPMM", kind: "dex" },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { name: "Orca Whirlpool", kind: "dex" },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { name: "Meteora DLMM", kind: "dex" },
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": { name: "Pump.fun", kind: "dex" },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { name: "PumpSwap AMM", kind: "dex" },
};

export const MINTS = {
  So11111111111111111111111111111111111111112: { symbol: "wSOL", decimals: 9 },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", decimals: 6, issuer: "Circle", stablecoin: true },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", decimals: 6, issuer: "Tether", stablecoin: true },
};

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const METADATA_PROGRAM = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";

export function programLabel(id) {
  return PROGRAMS[id]?.name ?? null;
}

export function mintSymbol(mint) {
  return MINTS[mint]?.symbol ?? null;
}

// Base58 alphabet without 0, O, I, l.
const B58 = "[1-9A-HJ-NP-Za-km-z]";
export const ADDRESS_RE = new RegExp(`^${B58}{32,44}$`);
export const SIGNATURE_RE = new RegExp(`^${B58}{64,90}$`);
