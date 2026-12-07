import assert from "node:assert/strict";
import test from "node:test";
import { intrinsicGas, LEVEL, suggestGasLimit, verdictOf } from "../src/preflight.js";

test("intrinsic gas counts data and payer_data bytes", () => {
  assert.equal(intrinsicGas({ to: "0x1111111111111111111111111111111111111111", data: "0x" }), 21_000n);
  // 2 nonzero bytes (16 each) + 1 zero byte (4)
  assert.equal(intrinsicGas({ to: "0x1111111111111111111111111111111111111111", data: "0x0a0b00" }), 21_036n);
  // 65-byte EOA payer_data is charged too
  const pd = "0x" + "11".repeat(65);
  assert.equal(intrinsicGas({ to: "0x1111111111111111111111111111111111111111", data: "0x", payerData: pd }), 21_000n + 65n * 16n);
});

test("contract creation adds 32000", () => {
  assert.equal(intrinsicGas({ to: null, data: "0x" }), 53_000n);
});

test("suggested gas limit adds 20% headroom", () => {
  assert.equal(suggestGasLimit(30_000n, 20_000n), 60_000n);
});

test("verdict is the worst level", () => {
  assert.equal(verdictOf([{ level: LEVEL.OK }]), LEVEL.OK);
  assert.equal(verdictOf([{ level: LEVEL.OK }, { level: LEVEL.WARN }]), LEVEL.WARN);
  assert.equal(verdictOf([{ level: LEVEL.WARN }, { level: LEVEL.BLOCK }]), LEVEL.BLOCK);
});
