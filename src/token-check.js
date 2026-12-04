// Pre-trade safety check for a Solana token mint, from on-chain data only.
// Reports facts and risk flags. It is not investment advice and does not say buy or sell.

import { address, getAddressEncoder, getProgramDerivedAddress, isOffCurveAddress } from "@solana/kit";
import { METADATA_PROGRAM, MINTS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./known.js";
import { formatUnits } from "./explain.js";

export const DISCLAIMER =
  "Automated on-chain facts and heuristics only. Not financial advice. A low score does not mean a token is safe.";

export async function metadataPda(mint) {
  const enc = getAddressEncoder();
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(METADATA_PROGRAM),
    seeds: [new TextEncoder().encode("metadata"), enc.encode(address(METADATA_PROGRAM)), enc.encode(address(mint))],
  });
  return pda;
}

// Metaplex Token Metadata account layout (borsh):
// key u8 | update_authority [32] | mint [32] | name str | symbol str | uri str |
// seller_fee_basis_points u16 | creators Option<Vec<{address[32], verified u8, share u8}>> |
// primary_sale_happened bool | is_mutable bool
export function parseMetaplexMetadata(buf) {
  let o = 0;
  const u8 = () => buf[o++];
  const u32 = () => {
    const v = buf.readUInt32LE(o);
    o += 4;
    return v;
  };
  const str = () => {
    const len = u32();
    const s = buf.subarray(o, o + len).toString("utf8").replace(/\0+$/g, "").trim();
    o += len;
    return s;
  };
  const key = u8();
  const updateAuthority = encodeBase58(buf.subarray(o, o + 32));
  o += 32;
  o += 32; // mint
  const name = str();
  const symbol = str();
  const uri = str();
  o += 2;
  if (u8() === 1) {
    const n = u32();
    o += n * 34;
  }
  const primarySaleHappened = u8() === 1;
  const isMutable = u8() === 1;
  return { key, updateAuthority, name, symbol, uri, primarySaleHappened, isMutable };
}

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function encodeBase58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58_ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

function isOffCurve(a) {
  try {
    return isOffCurveAddress(address(a));
  } catch {
    return true;
  }
}

function pct(part, whole) {
  if (whole === 0n) return 0;
  return Number((part * 1_000_000n) / whole) / 10_000;
}

export async function checkToken(rpc, mint, { now = Date.now() } = {}) {
  const acct = await rpc.getAccountInfo(mint);
  const value = acct?.value;
  if (!value) return { found: false, mint, error: "No account at this address." };
  if (value.owner !== TOKEN_PROGRAM && value.owner !== TOKEN_2022_PROGRAM)
    return { found: false, mint, error: "This address is not a token mint." };
  const parsed = value.data?.parsed;
  if (parsed?.type !== "mint") return { found: false, mint, error: "This address is a token account, not a mint." };
  const info = parsed.info;
  const decimals = info.decimals;
  const supply = BigInt(info.supply);
  const program = value.owner === TOKEN_2022_PROGRAM ? "token-2022" : "spl-token";

  const flags = [];
  const flag = (id, severity, points, detail) => flags.push({ id, severity, points, detail });

  // Regulated stablecoins keep mint and freeze authority by design; report it without scoring it as a trap.
  const known = MINTS[mint];
  if (known?.stablecoin) {
    if (info.mintAuthority || info.freezeAuthority)
      flag("issuer_controlled_stablecoin", "info", 0, `${known.symbol} is a centrally issued stablecoin: ${known.issuer} keeps mint and freeze authority, as expected.`);
  } else {
    if (info.mintAuthority) flag("mint_authority_active", "high", 30, "Someone can still mint new supply.");
    if (info.freezeAuthority) flag("freeze_authority_active", "high", 25, "Someone can freeze holders' token accounts.");
  }

  // Token-2022 extensions that change what holders can do.
  const extensions = (info.extensions ?? []).map((e) => e.extension);
  const ext = (name) => (info.extensions ?? []).find((e) => e.extension === name)?.state;
  if (ext("permanentDelegate")?.delegate)
    flag("permanent_delegate", "high", 30, "A permanent delegate can move or burn anyone's tokens.");
  if (ext("transferHook")?.programId)
    flag("transfer_hook", "medium", 15, "Every transfer calls a custom program, which can block or tax transfers.");
  const tf = ext("transferFeeConfig");
  if (tf) {
    const bps = tf.newerTransferFee?.transferFeeBasisPoints ?? tf.olderTransferFee?.transferFeeBasisPoints ?? 0;
    if (bps > 0) flag("transfer_fee", bps >= 500 ? "high" : "medium", bps >= 500 ? 20 : 10, `Transfers pay a ${bps / 100}% fee.`);
  }
  if (extensions.includes("nonTransferable")) flag("non_transferable", "high", 20, "Tokens cannot be transferred.");
  if (ext("defaultAccountState")?.accountState === "frozen")
    flag("default_frozen", "high", 20, "New token accounts start frozen.");
  if (ext("pausableConfig") || extensions.includes("pausableConfig"))
    flag("pausable", "high", 25, "An authority can pause all transfers.");
  if (ext("mintCloseAuthority")?.closeAuthority) flag("mint_close_authority", "low", 5, "The mint can be closed.");

  // Metadata: Token-2022 metadata extension, else Metaplex.
  let metadata = null;
  const tokenMetadata = ext("tokenMetadata");
  if (tokenMetadata) {
    metadata = {
      source: "token-2022",
      name: tokenMetadata.name,
      symbol: tokenMetadata.symbol,
      uri: tokenMetadata.uri,
      isMutable: !!tokenMetadata.updateAuthority,
    };
  } else {
    try {
      const pda = await metadataPda(mint);
      const md = await rpc.getAccountInfo(pda);
      const data = md?.value?.data;
      if (Array.isArray(data) && data[1] === "base64") {
        const m = parseMetaplexMetadata(Buffer.from(data[0], "base64"));
        metadata = { source: "metaplex", name: m.name, symbol: m.symbol, uri: m.uri, isMutable: m.isMutable };
      }
    } catch {
      metadata = null;
    }
  }
  if (!metadata) flag("no_metadata", "low", 5, "No name or symbol metadata found.");
  else if (metadata.isMutable) flag("metadata_mutable", "low", 5, "Name, symbol and image can still be changed.");

  // Holder concentration. Accounts owned by programs (pools, vaults, lockers) are shown but not counted as wallets.
  const holders = [];
  try {
    const largest = (await rpc.getTokenLargestAccounts(mint))?.value ?? [];
    const top = largest.slice(0, 10);
    const tokenAccts = top.length ? (await rpc.getMultipleAccounts(top.map((a) => a.address)))?.value ?? [] : [];
    const owners = tokenAccts.map((a) => a?.data?.parsed?.info?.owner ?? null);
    const ownerAccts = owners.filter(Boolean).length
      ? (await rpc.getMultipleAccounts(owners.map((o) => o ?? mint)))?.value ?? []
      : [];
    top.forEach((a, i) => {
      const owner = owners[i];
      const ownerAcct = ownerAccts[i] ?? null;
      // A wallet is a System-owned account, or an on-curve address with no SOL left (no account).
      // Off-curve addresses are program-derived (pools, vaults, lockers).
      let ownerType = "program_or_pda";
      if (ownerAcct) ownerType = ownerAcct.owner === SYSTEM_PROGRAM ? "wallet" : "program_or_pda";
      else if (owner && !isOffCurve(owner)) ownerType = "wallet";
      holders.push({
        tokenAccount: a.address,
        owner,
        ownerType,
        amount: formatUnits(BigInt(a.amount), decimals),
        percentOfSupply: pct(BigInt(a.amount), supply),
      });
    });
  } catch (err) {
    flags.push({ id: "holders_unavailable", severity: "info", points: 0, detail: "Holder data was not available from the RPC node." });
  }
  const wallets = holders.filter((h) => h.ownerType === "wallet");
  const top1Wallet = wallets[0]?.percentOfSupply ?? 0;
  const top10Wallets = Math.round(wallets.reduce((a, h) => a + h.percentOfSupply, 0) * 100) / 100;
  if (top1Wallet >= 20) flag("whale_wallet", "medium", 15, `One wallet holds ${top1Wallet}% of supply.`);
  if (top10Wallets >= 50) flag("concentrated_wallets", "medium", 15, `Top wallets hold ${top10Wallets}% of supply.`);

  // Age and activity from the most recent 1000 signatures touching the mint.
  let activity = null;
  try {
    const sigs = (await rpc.getSignaturesForAddress(mint, 1000)) ?? [];
    const times = sigs.map((s) => s.blockTime).filter(Boolean);
    const oldest = times.length ? Math.min(...times) : null;
    const complete = sigs.length < 1000;
    const ageHours = complete && oldest ? Math.round((now / 1000 - oldest) / 360) / 10 : null;
    activity = {
      recentSignatures: sigs.length,
      firstSeen: complete && oldest ? new Date(oldest * 1000).toISOString() : null,
      ageHours,
      note: complete ? null : "More than 1000 transactions touch this mint; age is older than the window checked.",
    };
    if (ageHours !== null && ageHours < 24) flag("very_new", "medium", 10, `Mint first seen ${ageHours} hours ago.`);
  } catch {
    activity = null;
  }

  const score = Math.min(100, flags.reduce((a, f) => a + f.points, 0));
  const level = score >= 50 ? "high" : score >= 20 ? "medium" : "low";
  return {
    found: true,
    mint,
    program,
    decimals,
    supply: formatUnits(supply, decimals),
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    extensions,
    metadata,
    topHolders: holders,
    concentration: { top1WalletPercent: top1Wallet, top10WalletsPercent: top10Wallets },
    activity,
    risk: { score, level, flags },
    disclaimer: DISCLAIMER,
  };
}
