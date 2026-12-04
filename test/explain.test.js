import { test } from "node:test";
import assert from "node:assert/strict";
import { explainTransaction, formatUnits } from "../src/explain.js";
import { addr, solTransferTx, swapTx } from "./helpers.js";

test("formatUnits handles decimals and negatives", () => {
  assert.equal(formatUnits(1_500_000_000n, 9), "1.5");
  assert.equal(formatUnits(-200_000_000n, 6), "-200");
  assert.equal(formatUnits(5000n, 9), "0.000005");
  assert.equal(formatUnits(0n, 6), "0");
});

test("explains a Jupiter swap from the fee payer's point of view", () => {
  const wallet = addr();
  const out = explainTransaction(swapTx(wallet), "sig1");
  assert.equal(out.status, "success");
  assert.equal(out.type, "swap");
  assert.equal(out.feePayer, wallet);
  assert.equal(out.feeSol, "0.000005");
  const sol = out.feePayerNetChanges.find((c) => c.asset === "SOL");
  const usdc = out.feePayerNetChanges.find((c) => c.asset === "USDC");
  assert.equal(sol.change, "-1.5");
  assert.equal(usdc.change, "200");
  assert.match(out.summary, /swapped 1\.5 SOL for 200 USDC via Jupiter Aggregator v6 \+ Raydium AMM v4/);
  assert.ok(out.programs.some((p) => p.name === "Compute Budget"));
});

test("explains a plain SOL transfer", () => {
  const to = addr();
  const out = explainTransaction(solTransferTx(addr(), to), "sig2");
  assert.equal(out.type, "sol_transfer");
  assert.equal(out.transfers[0].amount, "0.25");
  assert.equal(out.transfers[0].to, to);
  assert.match(out.summary, /sent 0\.25 SOL to/);
  const recv = out.solBalanceChanges.find((c) => c.account === to);
  assert.equal(recv.changeSol, "0.25");
});

test("reports failed transactions and that only the fee was charged", () => {
  const out = explainTransaction(solTransferTx(addr(), addr(), true), "sig3");
  assert.equal(out.status, "failed");
  assert.ok(out.error);
  assert.match(out.summary, /failed/);
  assert.ok(out.notes.some((n) => /only the fee/.test(n)));
  assert.deepEqual(out.feePayerNetChanges, []);
});

test("returns null for a missing transaction", () => {
  assert.equal(explainTransaction(null, "x"), null);
});
