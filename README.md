# pharos-sponsor-lens

Read-only tooling for Pharos `0x53` sponsored transactions on the Atlantic testnet (chain ID 688689). It answers three questions before and after you send a sponsored transaction: will the sponsor really pay, who actually paid, and how much sponsor budget did it use.

Built for the Build Gasless on Pharos challenge, Track 2 (preflight guard, diagnostics, pool monitor).

## What is in here

| Command | What it does |
| --- | --- |
| `node scripts/attribute.js <txHash...>` | Works out who paid each fee from sender balance changes and `gasUsed x effectiveGasPrice`. Does not trust the receipt `payer` field. Labels: `SPONSORED_SUCCESS`, `SPONSORED_APP_REVERT`, `REJECTED_SENDER_PAID`, `AMBIGUOUS`. |
| `node scripts/preflight.js --payer faucet` | Checks a transaction before sending: sender activation, vault gas price cap, vault balance, `willPay` simulation, app call simulation, and whether `gasLimit` is oversized. Blocks when `willPay` returns false. |
| `node scripts/monitor.js --blocks 300` | Scans recent blocks per sponsor: vault level, sponsored transaction count, paid vs reserved fees, burn rate and runway. |
| `node scripts/boundaries.js` | Verifies the submission evidence. For each transaction it reads sender balance and the sponsor quota (`remainingBudgetWei`) one block before and at the inclusion block, then checks the result. Sends nothing. |
| `node scripts/warmup.js` | Step 1 warmup: one valid sponsored transaction and one rejected one. |

## Findings

1. **The receipt `payer` field does not tell you who paid.** When a sponsor declines, the `0x53` transaction is still included with status `0x0`. The receipt still names the sponsor as payer, but the sender balance drops by exactly `gasUsed x effectiveGasPrice` and the sponsor vault does not move.
2. **Sponsor quota is charged on the reservation, not on the real fee.** Each approved call reserves `gasLimit x maxFeePerGas` and the difference is not given back. In our run a call with a real fee of 0.000034233 PROS used 0.0015 PROS of quota. Sizing `gasLimit` before sending saves budget, which is what the preflight check does.
3. **A reverting call still spends quota.** The sponsor pays the fee and the reservation is consumed even though the app call reverted.

## Setup

Node.js 20 or newer.

```bash
npm ci
npm test
```

`boundaries.js`, `attribute.js` and `monitor.js` only read from the chain. `warmup.js` and `preflight.js` need a throwaway testnet wallet:

```bash
cp .env.example .env
# put PHAROS_RPC_URL and SENDER_PRIVATE_KEY of a test wallet in .env
```

`.env` is in `.gitignore`. Never commit it. This repository contains no private keys.

## Reproduce the submission result

```bash
npm ci
node scripts/boundaries.js
```

The RPC defaults to the public Atlantic RPC. Set `PHAROS_RPC_URL` to use another one. It must serve historical `eth_getBalance` and `eth_call`. The script prints one line per transaction and ends with `ALL CHECKS PASSED`. See `SUBMISSION_PROOF.md` for the transactions and the expected numbers.
