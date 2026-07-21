/**
 * Permission Query Functions (read-only)
 *
 * These functions read and analyze KleverChain account permissions.
 * They do NOT modify any on-chain state — safe for both server and client.
 */

import { CONTRACT_TYPE, decodeOperations } from "./types";
import type { ChainPermission } from "./types";

const KLEVER_API_URL = "https://api.mainnet.klever.org";

// ── Pure Functions (no network calls) ───────────────────────────────────────

/**
 * Does this mask grant a given contract type?
 *
 * The layout is `globalBit = byteIndex * 8 + bitWithinByte`. An empty mask
 * means "all operations" on this chain, which a bot permission never uses — it
 * is treated as granting nothing rather than everything.
 *
 * @param operations - Hex mask from the chain, e.g. "100200000000"
 * @param contractType - Contract type id, e.g. CONTRACT_TYPE.claim
 */
export function maskGrants(
  operations: string | undefined,
  contractType: number
): boolean {
  const byteIndex = Math.floor(contractType / 8);
  const start = byteIndex * 2;
  if (!operations || operations.length < start + 2) return false;
  const byte = parseInt(operations.substring(start, start + 2), 16);
  return Number.isFinite(byte) && (byte & (1 << contractType % 8)) !== 0;
}

/** Convenience wrappers over `maskGrants` for the capabilities the bot can hold. */
export const maskGrantsClaim = (ops?: string) => maskGrants(ops, CONTRACT_TYPE.claim);
export const maskGrantsFreeze = (ops?: string) => maskGrants(ops, CONTRACT_TYPE.freeze);
export const maskGrantsDelegate = (ops?: string) => maskGrants(ops, CONTRACT_TYPE.delegate);

/**
 * Search a permissions array for the bot's CLAIM permission.
 * Returns the permission ID if found, or null.
 *
 * Matching on the bot's signature alone is not enough: an account may hold a
 * permission that lets the bot delegate but not claim, and reporting that as
 * the claim permission would make the bot sign claims with a mask that does
 * not grant Claim — rejected by the chain.
 *
 * @param permissions - Array of on-chain permissions
 * @param botAddress - The bot's KleverChain address to search for
 * @returns Permission ID (can be 0!) or null if not found
 */
export function findBotPermIdInList(
  permissions: Array<{
    id?: number;
    type?: number;
    operations?: string;
    signers?: Array<{ address: string }>;
  }>,
  botAddress: string
): number | null {
  for (const perm of permissions) {
    if (perm.type === 0) continue; // skip owner permission
    const hasBotSigner = perm.signers?.some((s) => s.address === botAddress);
    if (hasBotSigner && perm.id !== undefined && maskGrantsClaim(perm.operations)) {
      return perm.id;
    }
  }
  return null;
}

/**
 * Find the permission the bot may delegate with, if any.
 *
 * Matches on the Delegate bit rather than a permission name, since a name is a
 * label the account owner can set to anything.
 */
export function findBotDelegationPermId(
  permissions: Array<{
    id?: number;
    type?: number;
    operations?: string;
    signers?: Array<{ address: string }>;
  }>,
  botAddress: string
): number | null {
  for (const perm of permissions) {
    if (perm.type === 0) continue;
    const hasBotSigner = perm.signers?.some((s) => s.address === botAddress);
    if (hasBotSigner && perm.id !== undefined && maskGrantsDelegate(perm.operations)) {
      return perm.id;
    }
  }
  return null;
}

/**
 * Is the bot's claim permission missing something it needs?
 *
 * Checks capabilities, not equality with a canonical mask: the mask reflects
 * what the user actually enabled, so comparing against one fixed value would
 * flag every account that opted into less. Only the legacy claim-only mask is
 * genuinely stale — it predates auto-reinvest and cannot freeze. A missing
 * Delegate bit is not "outdated"; most users never enable delegation.
 *
 * @param permissions - Array of on-chain permissions
 * @param botAddress - The bot's KleverChain address
 * @returns true if a claim permission exists but cannot freeze
 */
export function isBotPermissionOutdated(
  permissions: Array<{ id?: number; type?: number; operations?: string; signers?: Array<{ address: string }> }>,
  botAddress: string
): boolean {
  for (const perm of permissions) {
    if (perm.type === 0) continue;
    const hasBotSigner = perm.signers?.some((s) => s.address === botAddress);
    if (hasBotSigner && perm.id !== undefined && maskGrantsClaim(perm.operations)) {
      return !maskGrantsFreeze(perm.operations);
    }
  }
  return false;
}

// ── Network Functions ───────────────────────────────────────────────────────

/**
 * Fetch account permissions and search for the bot's permission ID.
 *
 * @param ownerAddress - The account owner's address
 * @param botAddress - The bot's address to search for
 * @returns Permission ID or null if not found
 */
export async function findBotPermissionId(
  ownerAddress: string,
  botAddress: string
): Promise<number | null> {
  try {
    const res = await fetch(`${KLEVER_API_URL}/v1.0/address/${ownerAddress}`);
    if (!res.ok) return null;
    const json = await res.json();
    const account = json.data?.account;
    if (!account?.permissions) return null;

    const permissions = account.permissions as Array<{
      id?: number;
      type?: number;
      signers?: Array<{ address: string }>;
    }>;

    return findBotPermIdInList(permissions, botAddress);
  } catch (err) {
    console.error("Failed to fetch account permissions:", err);
    return null;
  }
}

/**
 * Fetch all account permissions from the KleverChain Explorer API.
 * Returns typed ChainPermission[] with decoded human-readable operation names.
 *
 * @param address - The account address to query
 * @returns Array of parsed permissions (empty array on error)
 */
export async function fetchAccountPermissions(
  address: string
): Promise<ChainPermission[]> {
  const res = await fetch(`${KLEVER_API_URL}/v1.0/address/${address}`);
  if (!res.ok) return [];
  const json = await res.json();
  const permissions = json.data?.account?.permissions;
  if (!permissions || !Array.isArray(permissions)) return [];

  return permissions.map((p: Record<string, unknown>) => ({
    id: (p.id as number) ?? 0,
    type: (p.type as number) ?? 0,
    typeName: (p.type as number) === 0 ? "Owner" : "User",
    permissionName: (p.permissionName as string) ?? "",
    operations: (p.operations as string) ?? "",
    operationsList: decodeOperations((p.operations as string) ?? ""),
    threshold: (p.Threshold as number) ?? (p.threshold as number) ?? 1,
    signers: ((p.signers as Array<Record<string, unknown>>) ?? []).map((s) => ({
      address: (s.address as string) ?? "",
      weight: (s.weight as number) ?? 1,
    })),
  }));
}
