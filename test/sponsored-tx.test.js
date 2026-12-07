import assert from "node:assert/strict";
import test from "node:test";
import { ethers } from "ethers";
import {
  decodeSignedTx,
  encodeSignedTx,
  encodeWillPay,
  payerDigest,
  senderDigest,
  signPayerData,
  signSponsoredTx,
  WILLPAY_SELECTOR,
} from "../src/sponsored-tx.js";

// Public Atlantic type-0x53 transaction, block 31731334:
// https://atlantic.pharosscan.xyz/tx/0xb5901368b444bd9ef84daf6625571ad92e657330682c7284f3fa440b3ca32fe6
const LIVE = {
  tx: {
    chainId: 688689n,
    nonce: 0n,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 20_000_000_000n,
    gasLimit: 200_000n,
    to: "0x3df046586e67937b2dc1cbbd376da36a23503bae",
    value: 0n,
    data: "0x",
    accessList: [],
    payer: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
    payerData: "0x",
  },
  sig: {
    yParity: 1,
    r: "0x11dd0788fda2b8563dfbad032c9d457678ab3c1691055e1c0b70e65b20804714",
    s: "0x31ce9e6a19af6487206d4a237573ab2c53d1bcdcbc02f364343e7319a2f182b8",
  },
  hash: "0xb5901368b444bd9ef84daf6625571ad92e657330682c7284f3fa440b3ca32fe6",
  sender: "0x3df046586E67937b2Dc1cBbd376dA36A23503BaE",
};

const senderKey = ethers.Wallet.createRandom().privateKey;
const payerKey = ethers.Wallet.createRandom().privateKey;
const base = (o = {}) => ({
  chainId: 688689n,
  nonce: 3n,
  maxPriorityFeePerGas: 0n,
  maxFeePerGas: 2_000_000_000n,
  gasLimit: 200_000n,
  to: "0x1111111111111111111111111111111111111111",
  value: 0n,
  data: "0x1234",
  accessList: [],
  payer: "0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356",
  payerData: "0x",
  ...o,
});

test("live Atlantic tx re-encodes to the on-chain hash and sender", () => {
  const d = decodeSignedTx(encodeSignedTx(LIVE.tx, LIVE.sig));
  assert.equal(d.hash, LIVE.hash);
  assert.equal(d.sender, LIVE.sender);
});

test("sign then decode round trip recovers sender and fields", () => {
  const raw = signSponsoredTx(base(), senderKey);
  assert.equal(raw.slice(0, 4), "0x53");
  const d = decodeSignedTx(raw);
  assert.equal(d.sender, new ethers.Wallet(senderKey).address);
  assert.equal(d.tx.nonce, 3n);
  assert.equal(d.tx.payer, "0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356");
  assert.equal(d.tx.data, "0x1234");
});

test("payer digest ignores to/value/data but binds gas fields", () => {
  const s = new ethers.Wallet(senderKey).address;
  const a = payerDigest(base(), s);
  assert.equal(a, payerDigest(base({ to: null, data: "0xff", value: 5n }), s));
  assert.notEqual(a, payerDigest(base({ gasLimit: 200_001n }), s));
  assert.notEqual(a, payerDigest(base({ nonce: 4n }), s));
});

test("sender and payer digests are domain separated", () => {
  const s = new ethers.Wallet(senderKey).address;
  assert.notEqual(senderDigest(base()), payerDigest(base(), s));
});

test("EOA payer_data is 65 bytes and recovers to the payer", () => {
  const s = new ethers.Wallet(senderKey).address;
  const pd = signPayerData(base(), s, payerKey);
  assert.equal(ethers.getBytes(pd).length, 65);
  const b = ethers.getBytes(pd);
  const rec = ethers.recoverAddress(payerDigest(base(), s), {
    r: ethers.hexlify(b.slice(0, 32)),
    s: ethers.hexlify(b.slice(32, 64)),
    yParity: b[64],
  });
  assert.equal(rec, new ethers.Wallet(payerKey).address);
});

test("willPay selector matches the spec", () => {
  assert.equal(WILLPAY_SELECTOR, "0x1e0cf379");
  assert.ok(encodeWillPay(base(), new ethers.Wallet(senderKey).address).startsWith("0x1e0cf379"));
});
