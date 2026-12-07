// Checks a planned 0x53 tx before broadcast. Read-only: never sends anything.
// Usage:
//   node scripts/preflight.js --payer <addr> --to <addr> [--data 0x..] [--value wei]
//                             [--gas 200000] [--maxfee-gwei 2] [--from <addr>]
// --from defaults to the address of SENDER_PRIVATE_KEY in .env.
// Exit code: 0 = OK, 1 = WARN, 2 = BLOCK.
import { ethers } from "ethers";
import { ADDRESSES, CHAIN_ID } from "../src/config.js";
import { accountState, pickFees, toJSON } from "../src/chain.js";
import { preflight } from "../src/preflight.js";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};

const payerArg = arg("payer", "faucet");
const payer =
  payerArg === "faucet" ? ADDRESSES.faucetSponsor : payerArg === "targeted" ? ADDRESSES.targetedSponsor : payerArg;
const from =
  arg("from") ?? (process.env.SENDER_PRIVATE_KEY ? new ethers.Wallet(process.env.SENDER_PRIVATE_KEY).address : null);
if (!from) {
  console.error("Give --from <address> or set SENDER_PRIVATE_KEY in .env");
  process.exit(3);
}
const to = arg("to", from);

const fees = await pickFees(payer);
const maxFee = arg("maxfee-gwei") ? ethers.parseUnits(arg("maxfee-gwei"), "gwei") : fees.maxFeePerGas;
const st = await accountState(from);

const tx = {
  chainId: CHAIN_ID,
  nonce: BigInt(arg("nonce", st.nonce)),
  maxPriorityFeePerGas: BigInt(arg("tip", "0")),
  maxFeePerGas: maxFee,
  gasLimit: BigInt(arg("gas", "200000")),
  to,
  value: BigInt(arg("value", "0")),
  data: arg("data", "0x"),
  accessList: [],
  payer,
  payerData: arg("payer-data", "0x"),
};

const r = await preflight(tx, from);
const icon = { OK: "  ok  ", WARN: " WARN ", BLOCK: "BLOCK " };
console.log(`\nPreflight ${r.sender} -> ${to} via payer ${r.payer}`);
console.log(`  gasLimit ${tx.gasLimit}, maxFee ${ethers.formatUnits(maxFee, "gwei")} gwei, reservation ${ethers.formatEther(r.reservation)} PHRS\n`);
for (const c of r.checks) console.log(`  [${icon[c.level]}] ${c.id.padEnd(18)} ${c.msg}`);
console.log(`\nVERDICT: ${r.verdict}${r.suggestedGasLimit ? `   (suggested gasLimit ${r.suggestedGasLimit})` : ""}`);
if (process.argv.includes("--json")) console.log(toJSON(r));
process.exit(r.verdict === "OK" ? 0 : r.verdict === "WARN" ? 1 : 2);
