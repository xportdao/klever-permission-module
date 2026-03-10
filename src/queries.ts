/**
 * Permission Query Functions (read-only)
 *
 * These functions read and analyze KleverChain account permissions.
 * They do NOT modify any on-chain state — safe for both server and client.
 */

import { BOT_OPERATIONS_BITMASK, decodeOperations } from "./types";
import type { ChainPermission } from "./types";

const KLEVER_API_URL = "https://api.mainnet.klever.org";

// ── Pure Functions (no network calls) ───────────────────────────────────────

/**
 * Search a permissions array for a specific bot's signer.
 * Returns the permission ID if found, or null.
 *
 * @param permissions - Array of on-chain permissions
 * @param botAddress - The bot's KleverChain address to search for
 * @returns Permission ID (can be 0!) or null if not found
 */
export function findBotPermIdInList(
  permissions: Array<{ id?: number; type?: number; signers?: Array<{ address: string }> }>,
  botAddress: string
): number | null {
  for (const perm of permissions) {
    if (perm.type === 0) continue; // skip owner permission
    const hasBotSigner = perm.signers?.some((s) => s.address === botAddress);
    if (hasBotSigner && perm.id !== undefined) {
      return perm.id;
    }
  }
  return null;
}

/**
 * Check if the bot's on-chain permission needs upgrading.
 * Returns true if the bot has a permission but its operations bitmask
 * doesn't match the expected value (e.g. old claim-only vs claim+freeze).
 *
 * @param permissions - Array of on-chain permissions
 * @param botAddress - The bot's KleverChain address
 * @returns true if the bot's permission exists but is outdated
 */
export function isBotPermissionOutdated(
  permissions: Array<{ id?: number; type?: number; operations?: string; signers?: Array<{ address: string }> }>,
  botAddress: string
): boolean {
  for (const perm of permissions) {
    if (perm.type === 0) continue;
    const hasBotSigner = perm.signers?.some((s) => s.address === botAddress);
    if (hasBotSigner && perm.id !== undefined) {
      return (perm.operations ?? "") !== BOT_OPERATIONS_BITMASK;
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
