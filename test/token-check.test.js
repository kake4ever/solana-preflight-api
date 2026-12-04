import { test } from "node:test";
import assert from "node:assert/strict";
import { checkToken, metadataPda, parseMetaplexMetadata, encodeBase58 } from "../src/token-check.js";
import { addr, fakeRpc, metaplexBuffer, mintAccount, tokenAccount, walletAccount, TOKEN22 } from "./helpers.js";

test("base58 encodes leading zeros", () => {
  assert.equal(encodeBase58(Buffer.alloc(32)), "11111111111111111111111111111111");
});

test("derives the Metaplex metadata PDA for USDC", async () => {
  const pda = await metadataPda("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  assert.equal(typeof pda, "string");
  assert.ok(pda.length >= 32 && pda.length <= 44);
});

test("parses Metaplex metadata including is_mutable", () => {
  const m = parseMetaplexMetadata(metaplexBuffer({ name: "Bonk", symbol: "BONK", isMutable: true }));
  assert.equal(m.name, "Bonk");
  assert.equal(m.symbol, "BONK");
  assert.equal(m.isMutable, true);
});

test("a clean token scores low", async () => {
  const mint = addr();
  const pda = await metadataPda(mint);
  const holders = Array.from({ length: 10 }, () => ({ wallet: addr(), acct: addr() }));
  const accounts = {
    [mint]: mintAccount(),
    [pda]: { owner: "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s", data: [metaplexBuffer({ isMutable: false }).toString("base64"), "base64"] },
  };
  for (const h of holders) {
    accounts[h.acct] = tokenAccount(h.wallet, mint);
    accounts[h.wallet] = walletAccount();
  }
  const rpc = fakeRpc({
    accounts,
    largest: { [mint]: holders.map((h) => ({ address: h.acct, amount: "20000000000" })) }, // 2% each
    signatures: { [mint]: Array.from({ length: 1000 }, () => ({ blockTime: 1700000000 })) },
  });
  const out = await checkToken(rpc, mint, { now: 1764720000000 });
  assert.equal(out.found, true);
  assert.equal(out.risk.level, "low");
  assert.equal(out.risk.score, 0);
  assert.equal(out.metadata.name, "Test");
  assert.equal(out.concentration.top1WalletPercent, 2);
  assert.equal(out.concentration.top10WalletsPercent, 20);
  assert.equal(out.activity.ageHours, null);
});

test("a dangerous Token-2022 token scores high with clear flags", async () => {
  const mint = addr();
  const whale = addr();
  const whaleAcct = addr();
  const poolAcct = addr();
  const poolPda = await metadataPda(addr()); // off-curve, no account -> program-derived
  const rpc = fakeRpc({
    accounts: {
      [mint]: mintAccount({
        program: TOKEN22,
        mintAuthority: addr(),
        freezeAuthority: addr(),
        extensions: [
          { extension: "permanentDelegate", state: { delegate: addr() } },
          { extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 1000 } } },
          { extension: "tokenMetadata", state: { name: "Rug", symbol: "RUG", uri: "", updateAuthority: addr() } },
        ],
      }),
      [whaleAcct]: tokenAccount(whale, mint),
      [whale]: walletAccount(),
      [poolAcct]: tokenAccount(poolPda, mint),
    },
    largest: {
      [mint]: [
        { address: poolAcct, amount: "500000000000" },
        { address: whaleAcct, amount: "400000000000" },
      ],
    },
    signatures: { [mint]: [{ blockTime: 1764720000 - 3600 * 5 }] },
  });
  const out = await checkToken(rpc, mint, { now: 1764720000000 });
  const ids = out.risk.flags.map((f) => f.id);
  for (const id of ["mint_authority_active", "freeze_authority_active", "permanent_delegate", "transfer_fee", "whale_wallet", "very_new", "metadata_mutable"])
    assert.ok(ids.includes(id), `missing flag ${id}`);
  assert.equal(out.risk.level, "high");
  assert.equal(out.risk.score, 100);
  assert.equal(out.topHolders[0].ownerType, "program_or_pda");
  assert.equal(out.concentration.top1WalletPercent, 40);
  assert.equal(out.activity.ageHours, 5);
  assert.equal(out.program, "token-2022");
});

test("rejects addresses that are not mints", async () => {
  const a = addr();
  const rpc = fakeRpc({ accounts: { [a]: walletAccount() } });
  const out = await checkToken(rpc, a);
  assert.equal(out.found, false);
  const missing = await checkToken(fakeRpc(), addr());
  assert.equal(missing.found, false);
});

test("USDC's issuer authorities are reported as expected, not as a trap", async () => {
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const rpc = fakeRpc({ accounts: { [mint]: mintAccount({ mintAuthority: addr(), freezeAuthority: addr() }) } });
  const out = await checkToken(rpc, mint, { now: 1764720000000 });
  const ids = out.risk.flags.map((f) => f.id);
  assert.ok(ids.includes("issuer_controlled_stablecoin"));
  assert.ok(!ids.includes("mint_authority_active"));
  assert.ok(out.risk.score < 20);
});

test("an on-curve owner with no SOL account still counts as a wallet", async () => {
  const mint = addr();
  const emptyWallet = "6YgWj2Vp2MtZSJU4bFgWDp1d6m93puKA75M4imFj33Cr"; // on-curve
  const acct = addr();
  const rpc = fakeRpc({
    accounts: { [mint]: mintAccount(), [acct]: tokenAccount(emptyWallet, mint) },
    largest: { [mint]: [{ address: acct, amount: "300000000000" }] },
  });
  const out = await checkToken(rpc, mint, { now: 1764720000000 });
  assert.equal(out.topHolders[0].ownerType, "wallet");
  assert.ok(out.risk.flags.some((f) => f.id === "whale_wallet"));
});
