import assert from "node:assert/strict";
import test from "node:test";
import { classify, VERDICT } from "../src/attribution.js";

const gwei = 1_000_000_000n;
const base = {
  is0x53: true,
  value: 0n,
  senderNoise: false,
  vaultNoise: false,
  payerLogCount: 0,
};

// Numbers from the live warmup run on Atlantic (2026-12-07).
test("sponsored success: sender unchanged, vault paid exactly the fee", () => {
  const fee = 58_730n * gwei;
  const r = classify({ ...base, status: 1, fee, senderDelta: 0n, vaultDelta: -fee, payerLogCount: 1 });
  assert.equal(r.verdict, VERDICT.SPONSORED_SUCCESS);
  assert.equal(r.paidBy, "payer");
});

test("rejected but included: sender charged, vault untouched", () => {
  const fee = 33_124n * gwei;
  const r = classify({ ...base, status: 0, fee, senderDelta: -fee, vaultDelta: 0n });
  assert.equal(r.verdict, VERDICT.REJECTED_SENDER_PAID);
  assert.equal(r.paidBy, "sender");
});

test("app revert after accepted authorization: payer still pays", () => {
  const fee = 40_000n * gwei;
  const r = classify({ ...base, status: 0, fee, senderDelta: 0n, vaultDelta: -fee, payerLogCount: 1 });
  assert.equal(r.verdict, VERDICT.SPONSORED_APP_REVERT);
  assert.equal(r.paidBy, "payer");
});

test("value is still taken from the sender when the payer pays gas", () => {
  const fee = 50_000n * gwei;
  const r = classify({ ...base, status: 1, fee, value: 7n, senderDelta: -7n, vaultDelta: -fee });
  assert.equal(r.paidBy, "payer");
});

test("noisy sender and shared payer block: falls back to vault untouched rule", () => {
  const fee = 30_000n * gwei;
  const r = classify({ ...base, status: 0, fee, senderDelta: -fee * 3n, senderNoise: true, vaultDelta: 0n });
  assert.equal(r.paidBy, "sender");
});

test("no readable state: ambiguous, never guesses", () => {
  const r = classify({ ...base, status: 1, fee: 1n, senderDelta: null, vaultDelta: null });
  assert.equal(r.verdict, VERDICT.AMBIGUOUS);
});

test("non-0x53 tx is self paid", () => {
  const r = classify({ ...base, is0x53: false, status: 1, fee: 1n, senderDelta: -1n, vaultDelta: null });
  assert.equal(r.verdict, VERDICT.SELF_PAID);
});
