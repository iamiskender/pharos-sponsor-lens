// Fee attribution for Pharos type-0x53 transactions.
// The receipt `payer` field only repeats the payer named in the tx body. It does NOT say
// who was charged: a sponsor-rejected tx that is still included keeps the sponsor in
// `payer` while the gas is taken from the sender. So attribution here is computed from
// state: sender balance at N-1 vs N, payer vault at N-1 vs N, and the fee of the tx.
import { ethers } from "ethers";
import { provider, registry, rpc } from "./chain.js";

export const VERDICT = {
  SPONSORED_SUCCESS: "SPONSORED_SUCCESS", // sponsor paid, body succeeded
  SPONSORED_APP_REVERT: "SPONSORED_APP_REVERT", // sponsor paid, body reverted (quota still consumed)
  REJECTED_SENDER_PAID: "REJECTED_SENDER_PAID", // willPay rejected, tx included, sender paid
  SELF_PAID: "SELF_PAID", // normal (non-0x53) tx, sender paid
  AMBIGUOUS: "AMBIGUOUS", // other activity in the block prevents exact proof
};

const big = (v) => (v === null || v === undefined ? null : BigInt(v));

/**
 * Pure decision function, unit-tested.
 * senderDelta / vaultDelta are balance(N) - balance(N-1), or null if not readable.
 * senderNoise / vaultNoise: true when other txs in block N also move that balance.
 */
export function classify(i) {
  const fee = i.fee;
  const valueOut = i.status === 1 ? i.value : 0n;
  const senderIfSenderPaid = -(valueOut + fee);
  const senderIfPayerPaid = -valueOut;
  const ev = [];

  if (!i.is0x53) {
    return { verdict: VERDICT.SELF_PAID, paidBy: "sender", evidence: ["not a type 0x53 tx"] };
  }

  let senderSays = null;
  if (i.senderDelta !== null && !i.senderNoise) {
    if (i.senderDelta === senderIfSenderPaid && fee > 0n) senderSays = "sender";
    else if (i.senderDelta === senderIfPayerPaid) senderSays = "payer";
    ev.push(
      `sender balance delta ${ethers.formatEther(i.senderDelta)} PHRS ` +
        `(sender-paid would be ${ethers.formatEther(senderIfSenderPaid)}, payer-paid would be ${ethers.formatEther(senderIfPayerPaid)})`,
    );
  } else if (i.senderNoise) {
    ev.push("sender has other activity in the same block");
  }

  let vaultSays = null;
  if (i.vaultDelta !== null) {
    // Settlement is per payer per block, so compare against all fees the payer accepted in block N.
    if (i.vaultDelta === 0n) vaultSays = "not-payer";
    else if (!i.vaultNoise && -i.vaultDelta === fee) vaultSays = "payer";
    else if (i.vaultDelta < 0n) vaultSays = "payer-or-others";
    ev.push(`payer vault delta ${ethers.formatEther(i.vaultDelta)} PHRS`);
  }

  if (i.payerLogCount > 0) ev.push(`${i.payerLogCount} log(s) emitted by the payer (authorization accepted)`);

  let paidBy = senderSays;
  if (!paidBy && vaultSays === "payer") paidBy = "payer";
  if (!paidBy && vaultSays === "not-payer" && i.senderDelta !== null && i.senderDelta < 0n) paidBy = "sender";
  if (!paidBy) return { verdict: VERDICT.AMBIGUOUS, paidBy: "unknown", evidence: ev };

  if (paidBy === "sender") return { verdict: VERDICT.REJECTED_SENDER_PAID, paidBy, evidence: ev };
  return {
    verdict: i.status === 1 ? VERDICT.SPONSORED_SUCCESS : VERDICT.SPONSORED_APP_REVERT,
    paidBy,
    evidence: ev,
  };
}

async function readAt(fn, blockTag) {
  try {
    return await fn(blockTag);
  } catch {
    return null;
  }
}

/** Collects on-chain facts for one tx and classifies it. */
export async function attribute(hash) {
  const [tx, rc] = await Promise.all([
    rpc("eth_getTransactionByHash", [hash]),
    rpc("eth_getTransactionReceipt", [hash]),
  ]);
  if (!tx) throw new Error(`tx not found: ${hash}`);
  if (!rc) throw new Error(`receipt not found (pending?): ${hash}`);

  const n = BigInt(rc.blockNumber);
  const block = await rpc("eth_getBlockByNumber", [ethers.toQuantity(n), true]);
  const is0x53 = BigInt(tx.type) === 0x53n;
  const sender = ethers.getAddress(tx.from);
  const payer = is0x53 && tx.payer ? ethers.getAddress(tx.payer) : null;
  const status = Number(BigInt(rc.status));
  const gasUsed = BigInt(rc.gasUsed);

  let price = big(rc.effectiveGasPrice);
  if (price === null) {
    const base = BigInt(block.baseFeePerGas ?? 0);
    const tip = BigInt(tx.maxPriorityFeePerGas ?? 0);
    const cap = BigInt(tx.maxFeePerGas ?? tx.gasPrice);
    price = base + (tip < cap - base ? tip : cap - base);
  }
  const fee = gasUsed * price;
  const value = BigInt(tx.value ?? 0);

  // Other txs in the same block that touch the same balances.
  const others = block.transactions.filter((t) => t.hash.toLowerCase() !== hash.toLowerCase());
  const senderNoise = others.some(
    (t) => ethers.getAddress(t.from) === sender || (t.to && ethers.getAddress(t.to) === sender),
  );
  const samePayer = payer
    ? others.filter((t) => t.payer && ethers.getAddress(t.payer) === payer).map((t) => t.hash)
    : [];

  const before = n - 1n;
  const [sb, sa, vb, va] = await Promise.all([
    readAt((b) => provider.getBalance(sender, b), before),
    readAt((b) => provider.getBalance(sender, b), n),
    payer ? readAt((b) => registry.lockedBalanceOf(payer, { blockTag: b }), before) : null,
    payer ? readAt((b) => registry.lockedBalanceOf(payer, { blockTag: b }), n) : null,
  ]);

  const payerLogCount = payer
    ? rc.logs.filter((l) => ethers.getAddress(l.address) === payer).length
    : 0;

  const facts = {
    hash,
    block: n,
    type: ethers.toQuantity(BigInt(tx.type)),
    status,
    sender,
    declaredPayer: payer,
    receiptPayerField: rc.payer ? ethers.getAddress(rc.payer) : null,
    to: tx.to ? ethers.getAddress(tx.to) : null,
    value,
    gasLimit: BigInt(tx.gas),
    gasUsed,
    effectiveGasPrice: price,
    fee,
    maxReservation: BigInt(tx.gas) * BigInt(tx.maxFeePerGas ?? tx.gasPrice ?? 0),
    senderBalanceBefore: sb,
    senderBalanceAfter: sa,
    senderDelta: sb !== null && sa !== null ? sa - sb : null,
    vaultBefore: vb,
    vaultAfter: va,
    vaultDelta: vb !== null && va !== null ? va - vb : null,
    otherTxsSamePayerInBlock: samePayer,
    senderNoise,
    payerLogCount,
  };
  const result = classify({
    is0x53,
    status,
    fee,
    value,
    senderDelta: facts.senderDelta,
    vaultDelta: facts.vaultDelta,
    senderNoise,
    vaultNoise: samePayer.length > 0,
    payerLogCount,
  });
  return { ...facts, ...result };
}
