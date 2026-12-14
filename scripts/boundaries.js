#!/usr/bin/env node
// Boundary verification for the Pharos "Build Gasless" Step 2 exercises.
//
// Read-only. Sends nothing. For each evidence transaction it reads, from chain data only:
//   - the receipt and the 0x53 transaction body
//   - the sender balance one block before and at the inclusion block
//   - the ChallengeSponsor remainingBudgetWei(sender) one block before and at the inclusion block
// and checks who paid the fee and whether the sponsor quota was charged.
//
// Usage:  node scripts/boundaries.js
// Env:    PHAROS_RPC_URL (default: public Atlantic RPC)
// Output: evidence/boundaries-<timestamp>.json and .md. Exit code 1 if any check fails.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ethers } from 'ethers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const RPC = process.env.PHAROS_RPC_URL || 'https://atlantic.dplabs-internal.com';
const CHAIN_ID = 688689;
const EXPLORER = 'https://atlantic.pharosscan.xyz';
const SPONSOR = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B'; // ChallengeSponsor
const ACCOUNT_A = '0x815db2CB448211d020FFBBdca22deD22354fF2C5';

const CASES = [
  {
    id: 'B1',
    label: 'Identity spoof: C sends with payerData naming A, C has no budget',
    hash: '0x522200cb66fddaf73d47880a539c928be4ee025075fe9e8e210bff88a54bf855',
    expectVerdict: 'REJECTED_SENDER_PAID',
    quotaCharged: false,
    watch: [{ name: 'A (named in payerData)', address: ACCOUNT_A }],
  },
  {
    id: 'B2',
    label: 'Call tampering: A adds value=1 to the approved call',
    hash: '0x7f7c8b9af452538d10fe8c799f8bc89f3245fd926742a8ce61db3cf40ee45e2c',
    expectVerdict: 'REJECTED_SENDER_PAID',
    quotaCharged: false,
    watch: [],
  },
  {
    id: 'B3',
    label: 'App revert: A approved call run(0) reverts inside ReferenceApp',
    hash: '0xc075dda14c6437343f1cb8de770275b967878c83e39516710de9e356ec3a101f',
    expectVerdict: 'SPONSORED_APP_REVERT',
    quotaCharged: true,
    watch: [],
  },
  {
    id: 'CONTROL',
    label: 'Control: B approved call run(1) succeeds',
    hash: '0x1213a861d021df5506b8eb891dd82a9a82d1daaa300e1d1adcafb89ab1ca19ac',
    expectVerdict: 'SPONSORED_SUCCESS',
    quotaCharged: true,
    watch: [],
  },
];

const iface = new ethers.Interface(['function remainingBudgetWei(address) view returns (uint256)']);
const provider = new ethers.JsonRpcProvider(RPC, ethers.Network.from(CHAIN_ID), { staticNetwork: true });

const toHex = (n) => '0x' + BigInt(n).toString(16);
const pros = (wei) => ethers.formatEther(wei);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params) {
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try {
      return await provider.send(method, params);
    } catch (e) {
      lastErr = e;
      await sleep(1500 * (i + 1));
    }
  }
  throw lastErr;
}

async function balanceAt(address, block) {
  return BigInt(await rpc('eth_getBalance', [address, toHex(block)]));
}

async function quotaAt(address, block) {
  const data = iface.encodeFunctionData('remainingBudgetWei', [address]);
  const raw = await rpc('eth_call', [{ to: SPONSOR, data }, toHex(block)]);
  return BigInt(iface.decodeFunctionResult('remainingBudgetWei', raw)[0]);
}

async function verifyCase(c) {
  const [tx, rc] = await Promise.all([
    rpc('eth_getTransactionByHash', [c.hash]),
    rpc('eth_getTransactionReceipt', [c.hash]),
  ]);
  if (!tx || !rc) throw new Error('transaction or receipt not found: ' + c.hash);

  const block = Number(BigInt(rc.blockNumber));
  const pre = block - 1;
  const sender = ethers.getAddress(tx.from);
  const gasUsed = BigInt(rc.gasUsed);
  const price = BigInt(rc.effectiveGasPrice ?? tx.gasPrice);
  const fee = gasUsed * price;
  const gasLimit = BigInt(tx.gas ?? tx.gasLimit);
  const maxFee = BigInt(tx.maxFeePerGas ?? tx.gasPrice);
  const reserve = gasLimit * maxFee;
  const succeeded = rc.status === '0x1';

  const balBefore = await balanceAt(sender, pre);
  const balAfter = await balanceAt(sender, block);
  const qBefore = await quotaAt(sender, pre);
  const qAfter = await quotaAt(sender, block);

  const senderDelta = balAfter - balBefore;
  const quotaDelta = qBefore - qAfter;

  let verdict = 'AMBIGUOUS';
  if (senderDelta === 0n && succeeded) verdict = 'SPONSORED_SUCCESS';
  else if (senderDelta === 0n && !succeeded) verdict = 'SPONSORED_APP_REVERT';
  else if (senderDelta === -fee && !succeeded) verdict = 'REJECTED_SENDER_PAID';

  const watched = [];
  for (const w of c.watch) {
    const before = await quotaAt(w.address, pre);
    const after = await quotaAt(w.address, block);
    watched.push({ name: w.name, address: w.address, before, after, unchanged: before === after });
  }

  const checks = [];
  checks.push({ name: `verdict is ${c.expectVerdict}`, ok: verdict === c.expectVerdict });
  if (c.quotaCharged) {
    checks.push({ name: 'quota charged exactly gasLimit x maxFeePerGas', ok: quotaDelta === reserve });
  } else {
    checks.push({ name: 'sponsor quota not charged', ok: quotaDelta === 0n });
  }
  for (const w of watched) checks.push({ name: `quota of ${w.name} unchanged`, ok: w.unchanged });

  return {
    id: c.id,
    label: c.label,
    hash: c.hash,
    explorer: `${EXPLORER}/tx/${c.hash}`,
    type: rc.type ?? tx.type,
    block,
    sender,
    status: succeeded ? 'success' : 'failed',
    verdict,
    expectVerdict: c.expectVerdict,
    gasUsed,
    effectiveGasPrice: price,
    fee,
    gasLimit,
    maxFeePerGas: maxFee,
    reserve,
    senderBalanceBefore: balBefore,
    senderBalanceAfter: balAfter,
    senderDelta,
    quotaBefore: qBefore,
    quotaAfter: qAfter,
    quotaDelta,
    watched,
    checks,
    pass: checks.every((x) => x.ok),
  };
}

const replacer = (_k, v) => (typeof v === 'bigint' ? v.toString() : v);

function renderMarkdown(results, meta) {
  const lines = [];
  lines.push('# Boundary verification report');
  lines.push('');
  lines.push(`Generated ${meta.generatedAt} against ${meta.rpcHost}, chain ${CHAIN_ID}, ChallengeSponsor \`${SPONSOR}\`.`);
  lines.push('');
  lines.push('| Case | Transaction | Verdict | Fee paid by | Fee (PROS) | Sender delta (PROS) | Quota charged (PROS) | Result |');
  lines.push('|------|-------------|---------|-------------|------------|---------------------|----------------------|--------|');
  for (const r of results) {
    const payer = r.verdict === 'REJECTED_SENDER_PAID' ? 'sender' : r.verdict.startsWith('SPONSORED') ? 'sponsor' : 'unknown';
    lines.push(
      `| ${r.id} | [${r.hash.slice(0, 10)}...](${r.explorer}) | ${r.verdict} | ${payer} | ${pros(r.fee)} | ${pros(r.senderDelta)} | ${pros(r.quotaDelta)} | ${r.pass ? 'PASS' : 'FAIL'} |`
    );
  }
  lines.push('');
  lines.push('## Per case');
  for (const r of results) {
    lines.push('');
    lines.push(`### ${r.id}: ${r.label}`);
    lines.push(`- Transaction: ${r.explorer} (type ${r.type}, block ${r.block}, status ${r.status})`);
    lines.push(`- Sender: \`${r.sender}\``);
    lines.push(`- gasUsed ${r.gasUsed} x effectiveGasPrice ${ethers.formatUnits(r.effectiveGasPrice, 'gwei')} gwei = ${pros(r.fee)} PROS`);
    lines.push(`- Reserved by sponsor policy: gasLimit ${r.gasLimit} x maxFeePerGas ${ethers.formatUnits(r.maxFeePerGas, 'gwei')} gwei = ${pros(r.reserve)} PROS`);
    lines.push(`- Sender balance, block ${r.block - 1} to ${r.block}: ${pros(r.senderBalanceBefore)} -> ${pros(r.senderBalanceAfter)}`);
    lines.push(`- remainingBudgetWei(sender), block ${r.block - 1} to ${r.block}: ${pros(r.quotaBefore)} -> ${pros(r.quotaAfter)}`);
    for (const w of r.watched) {
      lines.push(`- remainingBudgetWei(${w.name}), same blocks: ${pros(w.before)} -> ${pros(w.after)}`);
    }
    for (const c of r.checks) lines.push(`- [${c.ok ? 'x' : ' '}] ${c.name}`);
  }
  const charged = results.filter((r) => r.quotaDelta > 0n);
  if (charged.length) {
    lines.push('');
    lines.push('## Finding: quota is charged on the reservation, not on the actual fee');
    for (const r of charged) {
      lines.push(
        `- ${r.id}: actual fee ${pros(r.fee)} PROS, quota charged ${pros(r.quotaDelta)} PROS, difference ${pros(r.quotaDelta - r.fee)} PROS not returned to the budget.`
      );
    }
    lines.push('');
    lines.push('A tighter gasLimit reserves less budget. A preflight check that sizes gasLimit before sending saves quota.');
  }
  lines.push('');
  lines.push('## Receipt payer field is not proof of who paid');
  lines.push('For the rejected cases the receipt names the sponsor as payer, but the sender balance fell by exactly gasUsed x effectiveGasPrice and the sponsor quota did not move. Attribution here uses balances and quota reads, not the receipt field.');
  lines.push('');
  lines.push('## Reproduce');
  lines.push('```');
  lines.push('git clone <this repository> && cd pharos-sponsor-lens');
  lines.push('npm ci');
  lines.push('node scripts/boundaries.js');
  lines.push('```');
  lines.push('Read-only. Needs only an Atlantic RPC (PHAROS_RPC_URL, default is the public RPC). Historical balance and eth_call reads must be served by the RPC.');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const rpcHost = new URL(RPC).host;
  const net = await rpc('eth_chainId', []);
  if (Number(BigInt(net)) !== CHAIN_ID) throw new Error(`wrong chain ${BigInt(net)}, expected ${CHAIN_ID}`);

  const results = [];
  for (const c of CASES) {
    process.stdout.write(`${c.id.padEnd(8)} ${c.hash.slice(0, 12)}... `);
    try {
      const r = await verifyCase(c);
      results.push(r);
      console.log(`${r.verdict}  fee ${pros(r.fee)}  quota charged ${pros(r.quotaDelta)}  ${r.pass ? 'PASS' : 'FAIL'}`);
      for (const k of r.checks.filter((x) => !x.ok)) console.log(`         failed check: ${k.name}`);
    } catch (e) {
      console.log(`ERROR ${e.message}`);
      results.push({
        id: c.id, label: c.label, hash: c.hash, explorer: `${EXPLORER}/tx/${c.hash}`,
        verdict: 'ERROR', error: e.message, pass: false, checks: [], watched: [],
      });
    }
  }

  const meta = { generatedAt: new Date().toISOString(), rpcHost, chainId: CHAIN_ID, sponsor: SPONSOR };
  const okAll = results.every((r) => r.pass);
  const dir = path.join(__dirname, '..', 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = Date.now();
  const jsonPath = path.join(dir, `boundaries-${stamp}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify({ meta, allPass: okAll, results }, replacer, 2));
  const renderable = results.filter((r) => r.verdict !== 'ERROR');
  const mdPath = path.join(dir, `boundaries-${stamp}.md`);
  fs.writeFileSync(mdPath, renderMarkdown(renderable, meta));

  console.log(`\n${okAll ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'}`);
  console.log(`Saved ${path.relative(process.cwd(), jsonPath)} and ${path.relative(process.cwd(), mdPath)}`);
  process.exit(okAll ? 0 : 1);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
