/**
 * KleverChain Permission Types & Constants
 *
 * This module defines the on-chain permission model used by KleverChain.
 * Permissions control which operations a delegated signer (e.g. a bot) can perform
 * on behalf of the account owner.
 */

// ── KleverChain Contract Types ──────────────────────────────────────────────

/** All KleverChain contract types mapped to their bit positions in the operations bitmask */
export const OPERATION_NAMES: Record<number, string> = {
  0: "Transfer",
  1: "CreateAsset",
  2: "CreateValidator",
  3: "ValidatorConfig",
  4: "Freeze",
  5: "Unfreeze",
  6: "Delegate",
  7: "Undelegate",
  8: "Withdraw",
  9: "Claim",
  10: "Unjail",
  11: "AssetTrigger",
  12: "SetAccountName",
  13: "Proposal",
  14: "Vote",
  15: "ConfigITO",
  16: "SetITOPrices",
  17: "Buy",
  18: "Sell",
  19: "CancelMarketOrder",
  20: "CreateMarketplace",
  21: "ConfigMarketplace",
  22: "UpdateAccountPermission",
  23: "Deposit",
  24: "ITOTrigger",
};

// ── Operations Bitmask ──────────────────────────────────────────────────────

/**
 * The bot holds ONE permission whose mask is composed from the capabilities the
 * user enabled. There is no fixed mask to compare against — users opt into
 * different subsets, so a capability must be checked bit by bit.
 *
 * How the mask works:
 *   - Each contract type maps to a bit position (see OPERATION_NAMES above)
 *   - The mask is a hex string of 6 bytes, each holding 8 bit flags
 *   - `globalBit = byteIndex * 8 + bitWithinByte`
 *   - Byte 0 covers types 0-7, byte 1 covers types 8-15, and so on
 *
 * Capabilities the bot can be granted, and only these:
 *   - Claim (9)      → byte 1, bit 1 → "02" in byte 1 — collect staking rewards
 *   - Freeze (4)     → byte 0, bit 4 → 0x10 — re-stake claimed rewards (opt-in)
 *   - Delegate (6)   → byte 0, bit 6 → 0x40 — point a stake at another validator
 *   - Undelegate (7) → byte 0, bit 7 → 0x80 — granted alongside Delegate
 *
 * The bot CANNOT perform Transfer, Unfreeze, Withdraw or
 * UpdateAccountPermission under any configuration. Nothing it may do can move
 * funds off the account or out of staking — the worst any of it permits is
 * leaving a stake unassigned, and the owner can revoke the whole permission
 * with their own key at any time, from a wallet, without this application.
 */

/** Masks seen in production. Verify against the bits, not against this list. */
export const KNOWN_BOT_MASKS = {
  /** Claim only — legacy, predates auto-reinvest */
  claimOnly: "000200000000",
  /** Claim + Freeze — the common case */
  claimAndReinvest: "100200000000",
  /** Claim + Freeze + Delegate + Undelegate */
  claimReinvestAndDelegate: "d00200000000",
  /** Delegate + Undelegate, no claim rights */
  delegateOnly: "c00000000000",
} as const;

/**
 * @deprecated The bot no longer has a single canonical mask. Kept so existing
 * integrations keep compiling; use the `maskGrants*` helpers in `queries.ts`.
 */
export const BOT_OPERATIONS_BITMASK = KNOWN_BOT_MASKS.claimAndReinvest;

/** Contract type ids, for readers checking bit positions by hand. */
export const CONTRACT_TYPE = {
  transfer: 0,
  freeze: 4,
  unfreeze: 5,
  delegate: 6,
  undelegate: 7,
  withdraw: 8,
  claim: 9,
  updateAccountPermission: 22,
} as const;

// ── KleverChain SDK Contract Type Constants ─────────────────────────────────

/** UpdateAccountPermission contract type ID in KleverChain SDK */
export const TX_TYPE_UPDATE_ACCOUNT_PERMISSION = 22;

// ── Types ───────────────────────────────────────────────────────────────────

/** Parsed permission from the chain, with decoded operation names */
export interface ChainPermission {
  id: number;
  type: number;           // 0 = Owner, 1 = User
  typeName: string;       // "Owner" | "User"
  permissionName: string;
  operations: string;     // raw hex bitmask
  operationsList: string[]; // decoded human-readable operation names
  threshold: number;
  signers: Array<{ address: string; weight: number }>;
}

// ── Bitmask Decoder ─────────────────────────────────────────────────────────

/**
 * Decode a hex operations bitmask into human-readable operation names.
 *
 * The chain checks the mask only on User permissions (type 1): there an empty
 * mask allows nothing. Owner (type 0) is never checked against its mask and may
 * do everything whatever the mask says.
 *
 * @param hexMask - Hex mask from the chain
 * @param type - Permission type: 0 = Owner, 1 = User (default)
 *
 * @example
 *   decodeOperations("", 0)            // → ["All operations"]  (Owner)
 *   decodeOperations("")               // → ["None"]            (User)
 *   decodeOperations("100200000000")   // → ["Freeze", "Claim"]
 */
export function decodeOperations(hexMask: string, type: number = 1): string[] {
  if (type === 0) return ["All operations"];
  if (!hexMask) return ["None"];
  try {
    const ops: string[] = [];
    for (let byteIdx = 0; byteIdx < hexMask.length / 2; byteIdx++) {
      const byteVal = parseInt(hexMask.substring(byteIdx * 2, byteIdx * 2 + 2), 16);
      if (isNaN(byteVal)) continue;
      for (let bit = 0; bit < 8; bit++) {
        if (byteVal & (1 << bit)) {
          const globalBit = byteIdx * 8 + bit;
          ops.push(OPERATION_NAMES[globalBit] ?? `Type ${globalBit}`);
        }
      }
    }
    return ops.length > 0 ? ops : ["None"];
  } catch {
    return ["Unknown"];
  }
}
