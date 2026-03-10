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
 * Operations bitmask for the bot permission: Claim (bit 9) + Freeze (bit 4).
 *
 * How it works:
 *   - Each contract type maps to a bit position (see OPERATION_NAMES above)
 *   - The bitmask is a hex string where each byte contains 8 bit flags
 *   - Byte 0 (positions 0-7): bit 4 = Freeze → 0x10 → "10"
 *   - Byte 1 (positions 8-15): bit 9 = bit 1 of byte 1 → 0x02 → "02"
 *   - Remaining bytes: "00000000"
 *
 * Result: "100200000000"
 *
 * The bot CANNOT perform: Transfer, Unfreeze, Delegate, Undelegate,
 * Withdraw, UpdateAccountPermission, or any other operation.
 */
export const BOT_OPERATIONS_BITMASK = "100200000000";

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
 * @example
 *   decodeOperations("")              // → ["All operations"]
 *   decodeOperations("100200000000")  // → ["Freeze", "Claim"]
 */
export function decodeOperations(hexMask: string): string[] {
  if (!hexMask || hexMask === "") return ["All operations"];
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
