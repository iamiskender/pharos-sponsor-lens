// Preflight guard for Pharos type-0x53 transactions.
// Goal: catch a request BEFORE broadcast when it would
//   - be rejected by the sponsor (included anyway, sender pays gas: verified on Atlantic),
//   - revert in the app body (sponsor quota is still consumed),
//   - lock more sponsor budget than needed (gasLimit x maxFeePerGas is reserved up front),
//   - fail funding/fee rules of the SponsorRegistry vault.
// Preflight reduces avoidable failures. It does not change the protocol rule that an
// included app revert still consumes quota and gas.
import { ethers } from "ethers";
import { accountState, isActivated, provider, simulateWillPay, vaultState } from "./chain.js";
import { encodeWillPay } from "./sponsored-tx.js";

export const LEVEL = { OK: "OK", WARN: "WARN", BLOCK: "BLOCK" };

/** Intrinsic gas: 21000 base, calldata bytes (data + payer_data), contract creation surcharge. */
export function intrinsicGas(tx) {
  const bytes = [...ethers.getBytes(tx.data ?? "0x"), ...ethers.getBytes(tx.payerData ?? "0x")];
  const zeros = bytes.filter((b) => b === 0).length;
  let gas = 21_000n + BigInt(zeros) * 4n + BigInt(bytes.length - zeros) * 16n;
  if (!tx.to) gas += 32_000n;
  return gas;
}

/** Suggested gas limit: (body + authorization) with 20% headroom. */
export function suggestGasLimit(bodyGas, authGas) {
  return ((bodyGas + authGas) * 120n) / 100n;
}

/** Overall verdict is the worst check level. */
export function verdictOf(checks) {
  if (checks.some((c) => c.level === LEVEL.BLOCK)) return LEVEL.BLOCK;
  if (checks.some((c) => c.level === LEVEL.WARN)) return LEVEL.WARN;
  return LEVEL.OK;
}

const g = (w) => `${ethers.formatUnits(w, "gwei")} gwei`;
const e = (w) => `${ethers.formatEther(w)} PHRS`;

export async function preflight(tx, sender) {
  const checks = [];
  const add = (level, id, msg) => checks.push({ level, id, msg });

  const [state, vault, block] = await Promise.all([
    accountState(sender),
    vaultState(tx.payer),
    provider.getBlock("latest"),
  ]);
  const baseFee = block.baseFeePerGas ?? 0n;
  const maxFee = BigInt(tx.maxFeePerGas);
  const tip = BigInt(tx.maxPriorityFeePerGas ?? 0);
  const gasLimit = BigInt(tx.gasLimit);
  const value = BigInt(tx.value ?? 0);

  // Sender
  if (!isActivated(state)) add(LEVEL.BLOCK, "sender-activation", "sender is not activated on Atlantic (never funded): node rejects with INVALID_ACCOUNT_ADDRESS");
  else add(LEVEL.OK, "sender-activation", `sender activated (nonce ${state.nonce})`);
  if (BigInt(tx.nonce) !== BigInt(state.nonce)) add(LEVEL.BLOCK, "nonce", `tx nonce ${tx.nonce} != account nonce ${state.nonce}`);
  if (state.balance < value) add(LEVEL.BLOCK, "value", `sender balance ${e(state.balance)} cannot cover value ${e(value)} (value is never sponsored)`);

  // Fees vs vault
  if (tip > maxFee) add(LEVEL.BLOCK, "fee-order", "maxPriorityFeePerGas > maxFeePerGas");
  if (maxFee < baseFee) add(LEVEL.BLOCK, "fee-basefee", `maxFeePerGas ${g(maxFee)} < base fee ${g(baseFee)}`);
  if (vault.maxGasPrice > 0n && maxFee > vault.maxGasPrice)
    add(LEVEL.BLOCK, "fee-vault-cap", `maxFeePerGas ${g(maxFee)} > payer vault max_gasprice ${g(vault.maxGasPrice)}`);
  else add(LEVEL.OK, "fee-vault-cap", `maxFeePerGas ${g(maxFee)} within vault cap ${g(vault.maxGasPrice)}`);
  if (tip > 0n) add(LEVEL.WARN, "fee-tip", `priority fee ${g(tip)} raises the reservation; 0 works on Atlantic`);

  // Vault funding
  if (vault.pendingWithdrawal > 0n) add(LEVEL.BLOCK, "vault-withdrawal", `payer vault has a pending withdrawal (${e(vault.pendingWithdrawal)}): sponsorship disabled`);
  if (vault.locked === 0n) add(LEVEL.BLOCK, "vault-empty", "payer vault locked balance is 0");
  else add(LEVEL.OK, "vault-balance", `payer vault locked ${e(vault.locked)}`);

  // Gas sizing
  const intrinsic = intrinsicGas(tx);
  if (gasLimit < intrinsic) add(LEVEL.BLOCK, "gas-intrinsic", `gasLimit ${gasLimit} < intrinsic ${intrinsic}`);

  // Sponsor authorization (the check that saves the sender's gas)
  const auth = await simulateWillPay(tx, sender);
  if (!auth.approved)
    add(LEVEL.BLOCK, "willpay", `sponsor willPay returns false${auth.error ? ` (${auth.error})` : ""}: on Atlantic the tx is still included and the SENDER pays the gas`);
  else add(LEVEL.OK, "willpay", "sponsor willPay returns true");

  // App body
  let bodyGas = null;
  try {
    await provider.call({ from: sender, to: tx.to ?? undefined, data: tx.data ?? "0x", value });
    bodyGas = await provider.estimateGas({ from: sender, to: tx.to ?? undefined, data: tx.data ?? "0x", value });
    add(LEVEL.OK, "body", `app call succeeds in simulation (~${bodyGas} gas)`);
  } catch (err) {
    add(LEVEL.BLOCK, "body-revert", `app call reverts in simulation (${err.shortMessage || err.reason || "revert"}): if sent, the sponsor quota is still consumed`);
  }

  let authGas = null;
  try {
    authGas = await provider.estimateGas({ from: sender, to: tx.payer, data: encodeWillPay(tx, sender) });
  } catch {
    authGas = null;
  }

  let suggested = null;
  if (bodyGas !== null && authGas !== null) {
    // estimateGas on the body already includes 21000 base; willPay estimate does too, so remove one.
    suggested = suggestGasLimit(bodyGas, authGas - 21_000n > 0n ? authGas - 21_000n : authGas);
    if (gasLimit < suggested)
      add(LEVEL.WARN, "gas-low", `gasLimit ${gasLimit} below suggested ${suggested}: risk of out-of-gas (sponsor still pays)`);
    else if (gasLimit > suggested * 2n)
      add(LEVEL.WARN, "gas-oversized", `gasLimit ${gasLimit} is >2x suggested ${suggested}: reserves ${e(gasLimit * maxFee)} of sponsor quota instead of ${e(suggested * maxFee)}`);
    else add(LEVEL.OK, "gas-size", `gasLimit ${gasLimit} fits suggested ${suggested}`);
  }

  return {
    verdict: verdictOf(checks),
    checks,
    sender: ethers.getAddress(sender),
    payer: ethers.getAddress(tx.payer),
    baseFee,
    reservation: gasLimit * maxFee,
    bodyGas,
    authGas,
    suggestedGasLimit: suggested,
  };
}
