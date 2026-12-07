// Sponsor pool monitor: vault level, recent sponsored spend, burn rate, depletion forecast.
// Usage:
//   node scripts/monitor.js [--payers faucet,targeted,0x...] [--blocks 300] [--min 10] [--watch 60]
//   --min   : alert when locked balance (PHRS) falls below this
//   --watch : repeat every N seconds
// Read-only. Respects the public RPC limit (500 req / 5 min) with a small delay per block.
import { ethers } from "ethers";
import { ADDRESSES, addressUrl } from "../src/config.js";
import { provider, rpc, sleep, vaultState } from "../src/chain.js";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const alias = { faucet: ADDRESSES.faucetSponsor, targeted: ADDRESSES.targetedSponsor };
const payers = arg("payers", "faucet,targeted")
  .split(",")
  .map((p) => ethers.getAddress(alias[p.trim()] ?? p.trim()));
const LOOKBACK = Number(arg("blocks", "300"));
const MIN = ethers.parseEther(arg("min", "10"));
const WATCH = Number(arg("watch", "0"));
const E = (w) => `${Number(ethers.formatEther(w)).toFixed(9)} PHRS`;

async function scan() {
  const head = await provider.getBlockNumber();
  const from = head - LOOKBACK + 1;
  const stats = Object.fromEntries(
    payers.map((p) => [p, { txs: 0, ok: 0, failed: 0, gasUsed: 0n, fees: 0n, reserved: 0n, senders: new Set() }]),
  );
  let firstTs = null;
  let lastTs = null;

  for (let n = from; n <= head; n++) {
    const b = await rpc("eth_getBlockByNumber", [ethers.toQuantity(n), true]);
    if (!b) continue;
    const ts = Number(BigInt(b.timestamp));
    firstTs ??= ts;
    lastTs = ts;
    for (const t of b.transactions) {
      if (BigInt(t.type) !== 0x53n || !t.payer) continue;
      const p = ethers.getAddress(t.payer);
      if (!stats[p]) continue;
      const rc = await rpc("eth_getTransactionReceipt", [t.hash]);
      const s = stats[p];
      const used = BigInt(rc.gasUsed);
      const price = BigInt(rc.effectiveGasPrice ?? b.baseFeePerGas ?? 0);
      s.txs++;
      rc.status === "0x1" ? s.ok++ : s.failed++;
      s.gasUsed += used;
      // Fee is only the payer's if authorization was accepted: accepted auth leaves payer logs.
      if (rc.logs.some((l) => ethers.getAddress(l.address) === p)) s.fees += used * price;
      s.reserved += BigInt(t.gas) * BigInt(t.maxFeePerGas);
      s.senders.add(ethers.getAddress(t.from));
    }
    if (LOOKBACK > 50) await sleep(150);
  }
  return { head, from, seconds: lastTs && firstTs ? Math.max(1, lastTs - firstTs) : 1, stats };
}

async function report() {
  const { head, from, seconds, stats } = await scan();
  console.log(`\n[${new Date().toISOString()}] blocks ${from}..${head} (~${seconds}s window)`);
  for (const p of payers) {
    const v = await vaultState(p);
    const s = stats[p];
    const perHour = (s.fees * 3600n) / BigInt(seconds);
    const hoursLeft = perHour > 0n ? Number((v.locked * 100n) / perHour) / 100 : null;
    const alerts = [];
    if (v.pendingWithdrawal > 0n) alerts.push(`pending withdrawal ${E(v.pendingWithdrawal)}: sponsorship disabled`);
    if (v.locked < MIN) alerts.push(`locked below ${ethers.formatEther(MIN)} PHRS`);
    if (hoursLeft !== null && hoursLeft < 24) alerts.push(`depletes in ~${hoursLeft}h at current rate`);
    if (s.reserved > 0n && s.fees * 4n < s.reserved) alerts.push("reservations are >4x actual spend: gas limits oversized");

    console.log(`\n  payer ${p}`);
    console.log(`    vault locked     : ${E(v.locked)}   max_gasprice ${ethers.formatUnits(v.maxGasPrice, "gwei")} gwei`);
    console.log(`    sponsored txs    : ${s.txs} (${s.ok} ok, ${s.failed} failed) from ${s.senders.size} sender(s)`);
    console.log(`    paid by payer    : ${E(s.fees)}   reserved ${E(s.reserved)}`);
    console.log(`    burn rate        : ${E(perHour)} / hour${hoursLeft !== null ? `   runway ~${hoursLeft}h` : ""}`);
    console.log(`    status           : ${alerts.length ? "ALERT - " + alerts.join("; ") : "healthy"}`);
    console.log(`    explorer         : ${addressUrl(p)}`);
  }
}

await report();
while (WATCH > 0) {
  await sleep(WATCH * 1000);
  await report().catch((e) => console.log(`  monitor error: ${e.message}`));
}
