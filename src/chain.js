import { ethers } from "ethers";
import { ADDRESSES, CHAIN_ID, RPC_URL } from "./config.js";
import { encodeWillPay, sponsorIface } from "./sponsored-tx.js";

export const provider = new ethers.JsonRpcProvider(RPC_URL, Number(CHAIN_ID), {
  staticNetwork: true,
});

export const REGISTRY_ABI = [
  "function lockedBalanceOf(address payer) view returns (uint256)",
  "function maxGasPriceOf(address payer) view returns (uint256)",
  "function withdrawalOf(address payer) view returns (uint256 amount, uint256 unlockTime)",
];
export const registry = new ethers.Contract(ADDRESSES.sponsorRegistry, REGISTRY_ABI, provider);

export const fmt = (wei) => `${ethers.formatEther(wei)} PHRS`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Raw JSON-RPC call (keeps nonstandard fields such as the 0x53 `payer`). */
export const rpc = (method, params = []) => provider.send(method, params);

export async function accountState(address, blockTag = "latest") {
  const [balance, nonce, code] = await Promise.all([
    provider.getBalance(address, blockTag),
    provider.getTransactionCount(address, blockTag),
    provider.getCode(address, blockTag),
  ]);
  return { address: ethers.getAddress(address), balance, nonce, hasCode: code !== "0x" };
}

/**
 * Atlantic rejects senders that have never existed in state (INVALID_ACCOUNT_ADDRESS).
 * An account that holds PHRS or has sent a transaction exists, so it counts as activated.
 */
export function isActivated(state) {
  return state.balance > 0n || state.nonce > 0;
}

export async function vaultState(payer) {
  const [locked, maxGasPrice, withdrawal] = await Promise.all([
    registry.lockedBalanceOf(payer),
    registry.maxGasPriceOf(payer),
    registry.withdrawalOf(payer).catch(() => [0n, 0n]),
  ]);
  return {
    payer: ethers.getAddress(payer),
    locked,
    maxGasPrice,
    pendingWithdrawal: withdrawal[0],
  };
}

/** Simulates willPay exactly as the node calls it (caller = sender, zero value). */
export async function simulateWillPay(tx, sender) {
  try {
    const ret = await provider.call({ from: sender, to: tx.payer, data: encodeWillPay(tx, sender) });
    const [ok] = sponsorIface.decodeFunctionResult("willPay", ret);
    return { approved: Boolean(ok), raw: ret };
  } catch (e) {
    return { approved: false, error: e.shortMessage || e.message };
  }
}

/** Picks fees inside the payer's vault max gas price. */
export async function pickFees(payer) {
  const [block, vault] = await Promise.all([provider.getBlock("latest"), vaultState(payer)]);
  const base = block.baseFeePerGas ?? 1_000_000_000n;
  let maxFee = base * 2n;
  if (vault.maxGasPrice > 0n && maxFee > vault.maxGasPrice) maxFee = vault.maxGasPrice;
  if (maxFee < base) throw new Error(`payer max gas price ${vault.maxGasPrice} is below base fee ${base}`);
  return { baseFee: base, maxFeePerGas: maxFee, maxPriorityFeePerGas: 0n, vault };
}

export async function waitForReceipt(hash, timeoutMs = 90_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null);
    if (r) return r;
    await sleep(2_000);
  }
  return null;
}

/** Broadcasts a raw tx and never throws: returns either a hash or the node's error. */
export async function broadcast(raw) {
  try {
    const hash = await rpc("eth_sendRawTransaction", [raw]);
    return { hash };
  } catch (e) {
    const body = e?.error || e?.info?.error || {};
    return { error: body.message || e.shortMessage || e.message, code: body.code };
  }
}

export const toJSON = (obj) =>
  JSON.stringify(obj, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
