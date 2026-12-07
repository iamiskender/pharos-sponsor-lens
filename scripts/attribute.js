// Who actually paid the fee? Works from chain state, not from the receipt `payer` field.
// Usage: node scripts/attribute.js <txHash> [txHash ...]
import fs from "node:fs";
import { ethers } from "ethers";
import { attribute } from "../src/attribution.js";
import { txUrl } from "../src/config.js";
import { toJSON } from "../src/chain.js";

const hashes = process.argv.slice(2).filter((a) => /^0x[0-9a-fA-F]{64}$/.test(a));
if (hashes.length === 0) {
  console.error("Usage: node scripts/attribute.js <txHash> [txHash ...]");
  process.exit(1);
}

const E = (w) => (w === null ? "n/a" : `${ethers.formatEther(w)} PHRS`);
const results = [];

for (const h of hashes) {
  try {
    const r = await attribute(h);
    results.push(r);
    console.log(`\n${h}`);
    console.log(`  verdict          : ${r.verdict}  (fee paid by: ${r.paidBy})`);
    console.log(`  status           : ${r.status === 1 ? "success" : "failed"}   type ${r.type}   block ${r.block}`);
    console.log(`  sender           : ${r.sender}`);
    console.log(`  payer (tx body)  : ${r.declaredPayer ?? "-"}`);
    console.log(`  payer (receipt)  : ${r.receiptPayerField ?? "-"}`);
    console.log(`  gasUsed x price  : ${r.gasUsed} x ${ethers.formatUnits(r.effectiveGasPrice, "gwei")} gwei = ${E(r.fee)}`);
    console.log(`  max reservation  : ${E(r.maxReservation)}  (gasLimit x maxFeePerGas)`);
    console.log(`  sender balance   : ${E(r.senderBalanceBefore)} -> ${E(r.senderBalanceAfter)}`);
    console.log(`  payer vault      : ${E(r.vaultBefore)} -> ${E(r.vaultAfter)}`);
    if (r.otherTxsSamePayerInBlock.length) console.log(`  same-payer txs   : ${r.otherTxsSamePayerInBlock.length} other in block`);
    if (r.receiptPayerField && r.paidBy === "sender")
      console.log("  WARNING          : receipt names a payer, but the sender was charged");
    r.evidence.forEach((e) => console.log(`  - ${e}`));
    console.log(`  explorer         : ${txUrl(h)}`);
  } catch (e) {
    console.log(`\n${h}\n  ERROR: ${e.message}`);
    results.push({ hash: h, error: e.message });
  }
}

// Markdown report usable directly in the submission write-up.
const rows = results
  .filter((r) => !r.error)
  .map(
    (r) =>
      `| [${r.hash.slice(0, 10)}…](${txUrl(r.hash)}) | ${r.status === 1 ? "success" : "failed"} | ${r.declaredPayer ?? "-"} | **${r.paidBy}** | ${r.gasUsed} | ${E(r.fee)} | ${r.senderDelta === null ? "n/a" : E(r.senderDelta)} | ${r.vaultDelta === null ? "n/a" : E(r.vaultDelta)} | ${r.verdict} |`,
  );
const md = [
  "# Fee attribution report",
  "",
  `Generated ${new Date().toISOString()} on Pharos Atlantic Testnet (chain 688689).`,
  "",
  "Attribution is computed from state at block N-1 vs N (sender balance and payer vault in SponsorRegistry), not from the receipt `payer` field.",
  "",
  "| Tx | Status | Payer named in tx | Fee paid by | gasUsed | Fee | Sender Δ | Payer vault Δ | Verdict |",
  "|---|---|---|---|---|---|---|---|---|",
  ...rows,
  "",
].join("\n");

fs.mkdirSync("evidence", { recursive: true });
const stamp = Date.now();
fs.writeFileSync(`evidence/attribution-${stamp}.json`, toJSON(results));
fs.writeFileSync(`evidence/attribution-${stamp}.md`, md);
console.log(`\nSaved evidence/attribution-${stamp}.json and evidence/attribution-${stamp}.md`);
