// Pharos native sponsored transaction (EIP-2718 type 0x53).
// Spec: https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md
import { ethers } from "ethers";

export const TX_TYPE = 0x53;
const TYPE_HEX = "0x53";
const PAYER_MAGIC_HEX = "0x00";

const int = (v) => {
  const n = BigInt(v ?? 0);
  if (n < 0n) throw new Error("negative integer in tx field");
  return n === 0n ? "0x" : ethers.toBeHex(n);
};
const addr = (a) => (a ? ethers.getAddress(a).toLowerCase() : "0x");
const bytes = (b) => ethers.hexlify(b ?? "0x");
const accessList = (list = []) =>
  list.map(({ address, storageKeys }) => [addr(address), (storageKeys || []).map(bytes)]);

function unsignedFields(tx) {
  if (!tx.payer || BigInt(tx.payer) === 0n) throw new Error("payer must be a non-zero address");
  return [
    int(tx.chainId),
    int(tx.nonce),
    int(tx.maxPriorityFeePerGas),
    int(tx.maxFeePerGas),
    int(tx.gasLimit),
    addr(tx.to),
    int(tx.value),
    bytes(tx.data),
    accessList(tx.accessList),
    addr(tx.payer),
    bytes(tx.payerData),
  ];
}

/** keccak256(0x53 || rlp(first 11 fields)) */
export function senderDigest(tx) {
  return ethers.keccak256(ethers.concat([TYPE_HEX, ethers.encodeRlp(unsignedFields(tx))]));
}

/** keccak256(0x53 || 0x00 || rlp([chain_id, sender, nonce, max_priority_fee, max_fee, gas_limit])) */
export function payerDigest(tx, sender) {
  const fields = [
    int(tx.chainId),
    addr(sender),
    int(tx.nonce),
    int(tx.maxPriorityFeePerGas),
    int(tx.maxFeePerGas),
    int(tx.gasLimit),
  ];
  return ethers.keccak256(ethers.concat([TYPE_HEX, PAYER_MAGIC_HEX, ethers.encodeRlp(fields)]));
}

/** 65-byte payer_data (r || s || y_parity) for an EOA payer. */
export function signPayerData(tx, sender, payerPrivateKey) {
  const sig = new ethers.SigningKey(payerPrivateKey).sign(payerDigest(tx, sender));
  return ethers.concat([sig.r, sig.s, sig.yParity === 1 ? "0x01" : "0x00"]);
}

export function encodeSignedTx(tx, sig) {
  const fields = [...unsignedFields(tx), int(sig.yParity), int(sig.r), int(sig.s)];
  return ethers.concat([TYPE_HEX, ethers.encodeRlp(fields)]);
}

/** Signs as sender and returns the raw 0x53 transaction hex. */
export function signSponsoredTx(tx, senderPrivateKey) {
  const sig = new ethers.SigningKey(senderPrivateKey).sign(senderDigest(tx));
  return encodeSignedTx(tx, { yParity: sig.yParity, r: sig.r, s: sig.s });
}

const toBig = (h) => (h === "0x" ? 0n : BigInt(h));
const toAddr = (h) => (h === "0x" ? null : ethers.getAddress(h));

export function decodeSignedTx(raw) {
  const hex = ethers.hexlify(raw);
  if (!hex.startsWith(TYPE_HEX)) throw new Error("not a type 0x53 transaction");
  const f = ethers.decodeRlp("0x" + hex.slice(4));
  if (!Array.isArray(f) || f.length !== 14) throw new Error(`expected 14 fields, got ${f.length}`);
  const tx = {
    chainId: toBig(f[0]),
    nonce: toBig(f[1]),
    maxPriorityFeePerGas: toBig(f[2]),
    maxFeePerGas: toBig(f[3]),
    gasLimit: toBig(f[4]),
    to: toAddr(f[5]),
    value: toBig(f[6]),
    data: f[7],
    accessList: f[8].map(([a, keys]) => ({ address: ethers.getAddress(a), storageKeys: keys })),
    payer: ethers.getAddress(f[9]),
    payerData: f[10],
  };
  const sig = {
    yParity: Number(toBig(f[11])),
    r: ethers.zeroPadValue(f[12] === "0x" ? "0x00" : f[12], 32),
    s: ethers.zeroPadValue(f[13] === "0x" ? "0x00" : f[13], 32),
  };
  const sender = ethers.recoverAddress(senderDigest(tx), sig);
  return { tx, sig, sender, hash: ethers.keccak256(hex) };
}

// ---- willPay(PaymentContext) ----

export const SPONSOR_ABI = [
  "function willPay((uint256 chainId,address sender,uint64 nonce,uint64 gasLimit,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,(address to,uint256 value,bytes data)[] calls,bytes payerData) ctx) returns (bool)",
  "function supportsInterface(bytes4 interfaceId) view returns (bool)",
];
export const sponsorIface = new ethers.Interface(SPONSOR_ABI);
export const WILLPAY_SELECTOR = sponsorIface.getFunction("willPay").selector; // 0x1e0cf379

/** Builds the PaymentContext the node passes to willPay for this tx. */
export function paymentContext(tx, sender) {
  return {
    chainId: BigInt(tx.chainId),
    sender: ethers.getAddress(sender),
    nonce: BigInt(tx.nonce),
    gasLimit: BigInt(tx.gasLimit),
    maxFeePerGas: BigInt(tx.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? 0),
    calls: [
      {
        to: tx.to ? ethers.getAddress(tx.to) : ethers.ZeroAddress,
        value: BigInt(tx.value ?? 0),
        data: ethers.hexlify(tx.data ?? "0x"),
      },
    ],
    payerData: ethers.hexlify(tx.payerData ?? "0x"),
  };
}

export function encodeWillPay(tx, sender) {
  return sponsorIface.encodeFunctionData("willPay", [paymentContext(tx, sender)]);
}
