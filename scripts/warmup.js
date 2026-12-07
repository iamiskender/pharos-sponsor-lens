// Warmup from the challenge rules:
//   1. check that the sender address is activated
//   2. send one valid sponsored tx through the permissionless FaucetSponsor
//   3. send one intentionally rejected request and compare outcome, receipts and balances
// Usage: node scripts/warmup.js [--gas 200000]
import fs from "node:fs";
import { ethers } from "ethers";
import { ADDRESSES, CHAIN_ID, txUrl } from "../src/config.js";
import {
  accountState,
  broadcast,
  fmt,
  isActivated,
  pickFees,
  provider,
  rpc,
  simulateWillPay,
  toJSON,
  vaultState,
  waitForReceipt,
} from "../src/chain.js";
import { signSponsoredTx } from "../src/sponsored-tx.js";

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const GAS = BigInt(arg("gas", "200000"));

const key = process.env.SENDER_PRIVATE_KEY;
if (!key) {
  console.error("Set SENDER_PRIVATE_KEY in .env first");
  process.exit(1);
}
const wallet = new ethers.Wallet(key);
const sender = wallet.address;
const report = { sender, startedAt: new Date().toISOString(), steps: [] };

const line = (s = "") => console.log(s);
const delta = (a, b) => {
  const d = b - a;
  return d === 0n ? "0 (unchanged)" : `${d > 0n ? "+" : "-"}${ethers.formatEther(d < 0n ? -d : d)} PHRS`;
};

async function runCase(label, tx) {
  const before = await accountState(sender);
  const vaultBefore = await vaultState(tx.payer);
  const sim = await simulateWillPay(tx, sender);
  line(`\n== ${label}`);
  line(`  payer            : ${tx.payer}`);
  line(`  to               : ${tx.to}`);
  line(`  gasLimit         : ${tx.gasLimit}   maxFeePerGas: ${ethers.formatUnits(tx.maxFeePerGas, "gwei")} gwei`);
  line(`  willPay (eth_call): ${sim.approved}${sim.error ? `  (${sim.error})` : ""}`);

  const raw = signSponsoredTx(tx, key);
  const sent = await broadcast(raw);
  const out = { label, tx, simulation: sim, before, vaultBefore, broadcast: sent };

  if (sent.error) {
    line(`  broadcast        : REJECTED by node -> ${sent.error}`);
  } else {
    line(`  broadcast        : accepted, hash ${sent.hash}`);
    const receipt = await waitForReceipt(sent.hash);
    const body = await rpc("eth_getTransactionByHash", [sent.hash]).catch(() => null);
    out.receipt = receipt;
    out.txBody = body;
    if (receipt) {
      const status = receipt.status === "0x1" ? "SUCCESS" : "REVERTED/FAILED";
      line(`  receipt          : ${status}, block ${BigInt(receipt.blockNumber)}, gasUsed ${BigInt(receipt.gasUsed)}`);
      line(`  payer in tx/rcpt : ${body?.payer ?? "-"} / ${receipt.payer ?? "-"}`);
      line(`  explorer         : ${txUrl(sent.hash)}`);
    } else {
      line(`  receipt          : not found within 90s (check ${txUrl(sent.hash)})`);
    }
  }

  // Settlement is block-level, so read balances after the block is sealed.
  await new Promise((r) => setTimeout(r, 4000));
  const after = await accountState(sender);
  const vaultAfter = await vaultState(tx.payer);
  out.after = after;
  out.vaultAfter = vaultAfter;
  line(`  sender balance   : ${fmt(before.balance)} -> ${fmt(after.balance)}  [${delta(before.balance, after.balance)}]`);
  line(`  sender nonce     : ${before.nonce} -> ${after.nonce}`);
  line(`  payer vault      : ${fmt(vaultBefore.locked)} -> ${fmt(vaultAfter.locked)}  (shared vault, not attribution on its own)`);
  report.steps.push(out);
  return out;
}

// ---- 1. activation ----
const net = await provider.getNetwork();
if (net.chainId !== CHAIN_ID) throw new Error(`wrong chain ${net.chainId}, expected ${CHAIN_ID}`);
const st = await accountState(sender);
line(`Sender ${sender}`);
line(`  balance ${fmt(st.balance)}, nonce ${st.nonce}, activated: ${isActivated(st) ? "YES" : "NO"}`);
report.activation = { ...st, activated: isActivated(st) };
if (!isActivated(st)) {
  line("\nThis address is not activated yet. Get a small amount of PHRS from the faucet, then run again.");
  process.exit(1);
}

// ---- 2. valid sponsored tx via FaucetSponsor ----
const fees = await pickFees(ADDRESSES.faucetSponsor);
const validTx = {
  chainId: CHAIN_ID,
  nonce: BigInt(st.nonce),
  maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  maxFeePerGas: fees.maxFeePerGas,
  gasLimit: GAS,
  to: sender,
  value: 0n,
  data: "0x",
  accessList: [],
  payer: ADDRESSES.faucetSponsor,
  payerData: "0x",
};
const valid = await runCase("VALID: sponsored self-call via FaucetSponsor", validTx);

// ---- 3. intentionally rejected request ----
const nonce2 = BigInt((await accountState(sender)).nonce);
const fees2 = await pickFees(ADDRESSES.targetedSponsor).catch(() => fees);
const candidates = [
  {
    why: "TargetedSponsor does not authorize this sender/target",
    tx: { ...validTx, nonce: nonce2, payer: ADDRESSES.targetedSponsor, maxFeePerGas: fees2.maxFeePerGas },
  },
  {
    why: "gas reservation far above the FaucetSponsor period quota",
    tx: { ...validTx, nonce: nonce2, gasLimit: 15_000_000n },
  },
];
let chosen = null;
for (const c of candidates) {
  const sim = await simulateWillPay(c.tx, sender);
  if (!sim.approved) {
    chosen = c;
    break;
  }
}
if (!chosen) {
  line("\nNo rejection candidate simulated as rejected; skipping the rejected case.");
} else {
  report.rejectionReason = chosen.why;
  await runCase(`REJECTED (expected): ${chosen.why}`, chosen.tx);
}

// ---- save evidence ----
fs.mkdirSync("evidence", { recursive: true });
const file = `evidence/warmup-${Date.now()}.json`;
fs.writeFileSync(file, toJSON(report));
line(`\nEvidence saved to ${file}`);
if (valid.broadcast.hash) line(`Valid tx: ${txUrl(valid.broadcast.hash)}`);
