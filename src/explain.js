// Turn a jsonParsed Solana transaction into a plain, structured explanation.
// Deterministic: no LLM, no third-party data. Only what the chain itself recorded.

import { PROGRAMS, WSOL_MINT, mintSymbol, programLabel } from "./known.js";

const LAMPORTS_PER_SOL = 1_000_000_000n;
// Creating a token account costs about 0.00204 SOL of rent; SOL moves this small are often rent, not payment.
const RENT_NOISE_LAMPORTS = 3_000_000n;

export function formatUnits(raw, decimals) {
  const neg = raw < 0n;
  let v = neg ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  let frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  const s = frac ? `${whole}.${frac}` : `${whole}`;
  return neg ? `-${s}` : s;
}

function keyOf(k) {
  return typeof k === "string" ? k : k.pubkey;
}

function assetName(mint) {
  if (mint === "SOL") return "SOL";
  return mintSymbol(mint) ?? `token ${short(mint)}`;
}

export function short(addr) {
  return addr && addr.length > 10 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr;
}

function collectPrograms(tx) {
  const ids = [];
  const push = (ix) => {
    const id = ix.programId;
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const ix of tx.transaction.message.instructions ?? []) push(ix);
  for (const inner of tx.meta?.innerInstructions ?? []) for (const ix of inner.instructions ?? []) push(ix);
  return ids.map((id) => ({ id, name: programLabel(id), kind: PROGRAMS[id]?.kind ?? "unknown" }));
}

function solChanges(tx, keys) {
  const pre = tx.meta?.preBalances ?? [];
  const post = tx.meta?.postBalances ?? [];
  const fee = BigInt(tx.meta?.fee ?? 0);
  const out = [];
  keys.forEach((k, i) => {
    if (pre[i] === undefined || post[i] === undefined) return;
    let delta = BigInt(post[i]) - BigInt(pre[i]);
    // The fee payer (index 0) also paid the network fee; report the fee separately.
    if (i === 0) delta += fee;
    if (delta !== 0n) out.push({ account: k, lamports: delta });
  });
  return out;
}

function tokenChanges(tx) {
  const map = new Map(); // `${owner}|${mint}` -> {owner, mint, decimals, pre, post}
  const add = (list, field) => {
    for (const b of list ?? []) {
      const owner = b.owner ?? `account#${b.accountIndex}`;
      const k = `${owner}|${b.mint}`;
      const cur = map.get(k) ?? { owner, mint: b.mint, decimals: b.uiTokenAmount.decimals, pre: 0n, post: 0n };
      cur[field] += BigInt(b.uiTokenAmount.amount);
      map.set(k, cur);
    }
  };
  add(tx.meta?.preTokenBalances, "pre");
  add(tx.meta?.postTokenBalances, "post");
  const out = [];
  for (const v of map.values()) {
    const delta = v.post - v.pre;
    if (delta !== 0n) out.push({ owner: v.owner, mint: v.mint, decimals: v.decimals, raw: delta });
  }
  return out;
}

function parsedTransfers(tx) {
  const transfers = [];
  const visit = (ix) => {
    const p = ix.parsed;
    if (!p || typeof p !== "object") return;
    const info = p.info ?? {};
    if (ix.program === "system" && (p.type === "transfer" || p.type === "transferWithSeed")) {
      transfers.push({
        asset: "SOL",
        from: info.source,
        to: info.destination,
        amount: formatUnits(BigInt(info.lamports ?? 0), 9),
      });
    }
    if ((ix.program === "spl-token" || ix.program === "spl-token-2022") && /^transfer/.test(p.type)) {
      const amount = info.tokenAmount?.uiAmountString ?? info.amount;
      transfers.push({
        asset: info.mint ? assetName(info.mint) : "token",
        mint: info.mint ?? null,
        from: info.authority ?? info.multisigAuthority ?? info.source,
        fromTokenAccount: info.source,
        toTokenAccount: info.destination,
        amount: String(amount),
      });
    }
  };
  for (const ix of tx.transaction.message.instructions ?? []) visit(ix);
  for (const inner of tx.meta?.innerInstructions ?? []) for (const ix of inner.instructions ?? []) visit(ix);
  return transfers;
}

function classify({ programs, signerAssets, transfers, tx }) {
  const kinds = new Set(programs.map((p) => p.kind));
  const gained = signerAssets.filter((a) => a.raw > 0n && !(a.asset === "SOL" && a.raw < RENT_NOISE_LAMPORTS));
  const spent = signerAssets.filter((a) => a.raw < 0n && !(a.asset === "SOL" && -a.raw < RENT_NOISE_LAMPORTS));
  if (kinds.has("dex") && gained.length >= 1 && spent.length >= 1) return "swap";
  if (kinds.has("staking")) return "staking";
  const types = [];
  for (const ix of tx.transaction.message.instructions ?? []) if (ix.parsed?.type) types.push(`${ix.program}:${ix.parsed.type}`);
  if (types.some((t) => /spl-token(-2022)?:mintTo/.test(t))) return "token_mint";
  if (types.some((t) => /spl-token(-2022)?:burn/.test(t))) return "token_burn";
  if (kinds.has("nft")) return "nft_or_metadata";
  if (transfers.length && transfers.every((t) => t.asset === "SOL")) return "sol_transfer";
  if (transfers.length && transfers.some((t) => t.asset !== "SOL")) return "token_transfer";
  if (programs.every((p) => p.kind === "core")) return "system";
  return "program_interaction";
}

export function explainTransaction(tx, signature) {
  if (!tx) return null;
  const keys = (tx.transaction.message.accountKeys ?? []).map(keyOf);
  const signers = (tx.transaction.message.accountKeys ?? [])
    .filter((k) => typeof k === "object" && k.signer)
    .map((k) => k.pubkey);
  const feePayer = keys[0];
  const fee = BigInt(tx.meta?.fee ?? 0);
  const programs = collectPrograms(tx);
  const sol = solChanges(tx, keys);
  const tokens = tokenChanges(tx);
  const transfers = parsedTransfers(tx);

  // Net change for the fee payer, merging native SOL and wrapped SOL so swaps read naturally.
  const signerAssets = [];
  const feePayerSol = sol.find((s) => s.account === feePayer)?.lamports ?? 0n;
  const feePayerWsol = tokens.filter((t) => t.owner === feePayer && t.mint === WSOL_MINT).reduce((a, t) => a + t.raw, 0n);
  const netSol = feePayerSol + feePayerWsol;
  if (netSol !== 0n) signerAssets.push({ asset: "SOL", mint: null, decimals: 9, raw: netSol });
  for (const t of tokens) {
    if (t.owner !== feePayer || t.mint === WSOL_MINT) continue;
    signerAssets.push({ asset: assetName(t.mint), mint: t.mint, decimals: t.decimals, raw: t.raw });
  }

  const type = classify({ programs, signerAssets, transfers, tx });
  const success = tx.meta?.err == null;
  const notes = [];
  if (!success) notes.push("The transaction failed on-chain; only the fee was charged.");
  if (sol.some((s) => s.lamports !== 0n && (s.lamports < 0n ? -s.lamports : s.lamports) < RENT_NOISE_LAMPORTS))
    notes.push("Some small SOL changes are likely account rent (opening or closing token accounts), not payments.");
  const unknown = programs.filter((p) => !p.name);
  if (unknown.length) notes.push(`${unknown.length} program(s) are not in our label list; they are listed by address.`);

  const dexNames = programs.filter((p) => p.kind === "dex").map((p) => p.name);
  const summary = buildSummary({ type, success, feePayer, signerAssets, transfers, dexNames, fee });

  return {
    signature,
    status: success ? "success" : "failed",
    error: success ? null : tx.meta.err,
    slot: tx.slot,
    blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
    type,
    summary,
    feePayer,
    signers,
    feeSol: formatUnits(fee, 9),
    computeUnits: tx.meta?.computeUnitsConsumed ?? null,
    programs,
    feePayerNetChanges: signerAssets.map((a) => ({
      asset: a.asset,
      mint: a.mint,
      change: formatUnits(a.raw, a.decimals),
    })),
    solBalanceChanges: sol.map((s) => ({ account: s.account, changeSol: formatUnits(s.lamports, 9) })),
    tokenBalanceChanges: tokens.map((t) => ({
      owner: t.owner,
      mint: t.mint,
      symbol: mintSymbol(t.mint),
      change: formatUnits(t.raw, t.decimals),
    })),
    transfers,
    notes,
  };
}

function buildSummary({ type, success, feePayer, signerAssets, transfers, dexNames, fee }) {
  const who = `Wallet ${short(feePayer)}`;
  const tail = `Fee ${formatUnits(fee, 9)} SOL.`;
  if (!success) return `${who} sent a transaction that failed. ${tail}`;
  const fmt = (a) => `${formatUnits(a.raw < 0n ? -a.raw : a.raw, a.decimals)} ${a.asset}`;
  if (type === "swap") {
    const spent = signerAssets.filter((a) => a.raw < 0n && !(a.asset === "SOL" && -a.raw < RENT_NOISE_LAMPORTS));
    const got = signerAssets.filter((a) => a.raw > 0n && !(a.asset === "SOL" && a.raw < RENT_NOISE_LAMPORTS));
    const via = dexNames.length ? ` via ${dexNames.join(" + ")}` : "";
    return `${who} swapped ${spent.map(fmt).join(" + ")} for ${got.map(fmt).join(" + ")}${via}. ${tail}`;
  }
  if (type === "sol_transfer" || type === "token_transfer") {
    const t = transfers.slice(0, 3).map((x) => `${x.amount} ${x.asset} to ${short(x.to ?? x.toTokenAccount)}`);
    const more = transfers.length > 3 ? ` and ${transfers.length - 3} more` : "";
    return `${who} sent ${t.join(", ")}${more}. ${tail}`;
  }
  const changes = signerAssets.length ? ` Net change for the fee payer: ${signerAssets.map((a) => `${a.raw < 0n ? "-" : "+"}${fmt(a)}`).join(", ")}.` : "";
  return `${who} ran a ${type.replace(/_/g, " ")} transaction.${changes} ${tail}`;
}
