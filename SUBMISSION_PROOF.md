# Submission proof: pharos-sponsor-lens

Track 2: preflight guard, diagnostics and pool monitor for `0x53` sponsored transactions.

- Network: Pharos Atlantic testnet, chain ID 688689
- Sponsor: ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`
- Target: ReferenceApp `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`
- Wallets (cohort_64): A `0x815db2CB448211d020FFBBdca22deD22354fF2C5`, B `0x84AD64bf4d1fEc3614381844D029270037CCe47E`, C `0x75778C1ECAe9d6fBE6EE5708Fb9ED8606FF1f862`
- Starting budgets: A 0.02 PROS, B 0.01 PROS, C 0

The transactions below were sent with the official starter kit exercises (`challenge:01` and `challenge:02`). The deliverable of this submission is the tooling in this repository: it attributes the fees, reads the sponsor quota before and after each transaction, and verifies the result.

## Boundaries (on-chain evidence)

| ID | Boundary | Transaction | Status | Fee paid by | Fee (PROS) | Sponsor quota charged (PROS) |
| --- | --- | --- | --- | --- | --- | --- |
| B1 | C spoofs identity: payerData names A, C has no budget | [0x522200cb...](https://atlantic.pharosscan.xyz/tx/0x522200cb66fddaf73d47880a539c928be4ee025075fe9e8e210bff88a54bf855) | failed | sender (C) | 0.00002912 | 0 |
| B2 | A tampers with the approved call (adds value=1) | [0x7f7c8b9a...](https://atlantic.pharosscan.xyz/tx/0x7f7c8b9af452538d10fe8c799f8bc89f3245fd926742a8ce61db3cf40ee45e2c) | failed | sender (A) | 0.000027399 | 0 |
| B3 | A's approved call reverts inside ReferenceApp (`run(0)`) | [0xc075dda1...](https://atlantic.pharosscan.xyz/tx/0xc075dda14c6437343f1cb8de770275b967878c83e39516710de9e356ec3a101f) | failed | sponsor | 0.000034233 | 0.0015 |

In B1 and B2 the receipt names the sponsor as payer, but the sender paid the fee and the sponsor quota did not move. In B1 the quota of A, the account named in payerData, stayed at 0.02 PROS.

## Control transaction (B)

| Transaction | Status | Fee paid by | Fee (PROS) | Sponsor quota charged (PROS) |
| --- | --- | --- | --- | --- |
| [0x1213a861...](https://atlantic.pharosscan.xyz/tx/0x1213a861d021df5506b8eb891dd82a9a82d1daaa300e1d1adcafb89ab1ca19ac) | success | sponsor | 0.000034266 | 0.00053477 |

B's balance did not change. Its quota went from 0.01 to 0.00946523 PROS.

## Quota ledger

| Wallet | Start | End | Charged by |
| --- | --- | --- | --- |
| A | 0.02 | 0.0185 | B3 (revert, 0.0015 reserved) |
| B | 0.01 | 0.00946523 | control (0.00053477 reserved) |
| C | 0 | 0 | nothing |

## Verification

`node scripts/boundaries.js` reads the sender balance and `remainingBudgetWei(sender)` at the block before and at the inclusion block of each transaction above. Result of the run:

```
B1       REJECTED_SENDER_PAID  fee 0.00002912   quota charged 0.0      PASS
B2       REJECTED_SENDER_PAID  fee 0.000027399  quota charged 0.0      PASS
B3       SPONSORED_APP_REVERT  fee 0.000034233  quota charged 0.0015   PASS
CONTROL  SPONSORED_SUCCESS     fee 0.000034266  quota charged 0.00053477 PASS
ALL CHECKS PASSED
```

Fee attribution with `node scripts/attribute.js <hash...>` gives the same verdicts. Its reports are in `evidence/`.

## Evidence files

- `evidence/boundaries-1797272950945.json` and `.md`: boundary verification run
- `evidence/attribution-1797272394856.json` and `.md`: fee attribution for B1, B2 and the control
- `evidence/attribution-1797272571369.json` and `.md`: fee attribution for B3
- `evidence/warmup-1796653841078.json`: Step 1 warmup (FaucetSponsor valid transaction and a rejected one)
- `evidence/kit-boundary-summary.json`: summary written by the starter kit `./lab proof-pack`, which also passed its private key scan

## Reproduce

```bash
git clone https://github.com/iamiskender/pharos-sponsor-lens
cd pharos-sponsor-lens
npm ci
node scripts/boundaries.js
```

This is read-only and needs no keys, only an Atlantic RPC (`PHAROS_RPC_URL`, default is the public RPC). To produce new transactions, use the official starter kit with your own A, B and C wallets (`npm run challenge:01 -- --broadcast`, then `npm run challenge:02 -- --broadcast`) and run `attribute.js` on the new hashes.

No private keys are included in this repository.
