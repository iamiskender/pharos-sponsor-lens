import "dotenv/config";

export const CHAIN_ID = 688689n;

export const RPC_URL = process.env.PHAROS_RPC_URL || "https://atlantic.dplabs-internal.com";

export const EXPLORER = "https://atlantic.pharosscan.xyz";

export const ADDRESSES = {
  // Permissionless warmup sponsor (FaucetSponsor)
  faucetSponsor: "0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356",
  // Core challenge sponsor (TargetedSponsor)
  targetedSponsor: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66",
  // SponsorRegistry used by the live sponsors on Atlantic
  sponsorRegistry: "0x6971878d08a820dcd2ac83a879752788ade4f6c5",
};

export const txUrl = (hash) => `${EXPLORER}/tx/${hash}`;
export const addressUrl = (addr) => `${EXPLORER}/address/${addr}`;
