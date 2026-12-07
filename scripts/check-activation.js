// Usage: node scripts/check-activation.js [address ...]
// With no arguments, checks the address of SENDER_PRIVATE_KEY from .env.
import { ethers } from "ethers";
import { addressUrl } from "../src/config.js";
import { accountState, fmt, isActivated, provider } from "../src/chain.js";

let targets = process.argv.slice(2);
if (targets.length === 0) {
  if (!process.env.SENDER_PRIVATE_KEY) {
    console.error("Give an address, or set SENDER_PRIVATE_KEY in .env");
    process.exit(1);
  }
  targets = [new ethers.Wallet(process.env.SENDER_PRIVATE_KEY).address];
}

const net = await provider.getNetwork();
const block = await provider.getBlockNumber();
console.log(`chainId ${net.chainId}, block ${block}\n`);

for (const t of targets) {
  const s = await accountState(t);
  const ok = isActivated(s);
  console.log(`${s.address}`);
  console.log(`  balance   : ${fmt(s.balance)}`);
  console.log(`  nonce     : ${s.nonce}`);
  console.log(`  activated : ${ok ? "YES" : "NO (send it a small amount of PHRS from the faucet once)"}`);
  console.log(`  explorer  : ${addressUrl(s.address)}\n`);
}
