/**
 * Permission Mutation Functions (write operations)
 *
 * These functions modify on-chain account permissions via the Klever Web SDK.
 * They require a browser environment with window.kleverWeb (Klever Extension
 * or Klever Wallet Mobile Browser).
 *
 * SECURITY GUARANTEES:
 * 1. grantClaimPermission — keeps the owner permission and every other permission
 *    verbatim; replaces only what the bot already signs
 * 2. revokePermission — removes every permission the bot signs, keeps the rest verbatim
 * 3. Both stop without changing anything when the current permissions cannot be
 *    read, and refuse an owner the connected key cannot satisfy alone (see update.ts)
 * 4. restoreOwnerPermission — recovery function to reset account to owner-only
 * 5. restoreOwnerForAccount — remote recovery for accounts where owner was transferred
 *
 * The user's wallet ALWAYS signs the transaction — no private keys are stored or transmitted.
 */

import { TX_TYPE_UPDATE_ACCOUNT_PERMISSION, BOT_OPERATIONS_BITMASK } from "./types";
import {
  buildGrantPermissions,
  buildRevokePermissions,
  fetchRawPermissions,
  ownerPermissionId,
} from "./update";

// ── Klever Web SDK type declaration ─────────────────────────────────────────

declare global {
  interface Window {
    kleverWeb?: {
      initialize: () => Promise<void>;
      getWalletAddress: () => Promise<string>;
      buildTransaction: (
        contracts: Array<{ type: number; payload: Record<string, unknown> }>,
        txData?: Record<string, unknown>,
        options?: Record<string, unknown>
      ) => Promise<unknown>;
      signTransaction: (tx: unknown) => Promise<unknown>;
      broadcastTransactions: (txs: unknown[]) => Promise<string>;
    };
  }
}

const KLEVER_API_URL = "https://api.mainnet.klever.org";
const KLEVER_NODE_URL = "https://node.mainnet.klever.org";

// ── Helper: Extract TX hash from various broadcast response formats ─────────

function extractTxHash(result: unknown): string {
  if (typeof result === "string") return result;
  if (result && typeof result === "object") {
    const obj = result as Record<string, unknown>;
    const hash = obj.hash ?? obj.txHash ?? obj.data;
    if (typeof hash === "string") return hash;
    if (hash && typeof hash === "object") {
      const txsHashes = (hash as Record<string, unknown>).txsHashes;
      if (Array.isArray(txsHashes) && txsHashes.length > 0) return String(txsHashes[0]);
    }
  }
  return String(result);
}

// ── Grant Permission ────────────────────────────────────────────────────────

/**
 * Grant a scoped permission to a bot address.
 *
 * IMPORTANT: KleverChain's UpdateAccountPermission replaces the ENTIRE permissions
 * list on-chain. This function:
 *   1. Fetches the account's current permissions — and stops if that read fails
 *   2. Reproduces the owner permission (type 0) verbatim, first in the list
 *   3. Reproduces every permission the bot does not sign verbatim
 *   4. Appends the bot permission with the specified operations bitmask
 *
 * The bot permission is created as type 1 (User) with threshold 1,
 * meaning only the bot's signature is needed for allowed operations.
 *
 * The bot holds exactly one permission. Re-granting replaces it, so adding or
 * removing a capability is a single transaction — and since the ~1002 KLV
 * network fee applies to every permission update, a second permission would
 * mean charging the user that fee twice for the same account.
 *
 * @param botAddress - The bot's KleverChain address to grant permission to
 * @param operations - Operations bitmask composed from the capabilities the
 *   user enabled. See `KNOWN_BOT_MASKS` for the combinations in production.
 * @returns Transaction hash
 * @throws PermissionUpdateError when permissions cannot be read or the owner
 *   permission needs more than the connected key's signature
 */
export async function grantClaimPermission(
  botAddress: string,
  operations: string = BOT_OPERATIONS_BITMASK
): Promise<string> {
  if (!window.kleverWeb) {
    throw new Error("Klever Wallet not detected");
  }

  const ownerAddress = await window.kleverWeb.getWalletAddress();

  const current = await fetchRawPermissions(KLEVER_API_URL, ownerAddress);
  const permissions = buildGrantPermissions(current, ownerAddress, botAddress, operations);

  const unsignedTx = await window.kleverWeb.buildTransaction(
    [
      {
        type: TX_TYPE_UPDATE_ACCOUNT_PERMISSION,
        payload: { permissions },
      },
    ],
    undefined,
    { permID: ownerPermissionId(current) }
  );

  const signedTx = await window.kleverWeb.signTransaction(unsignedTx);
  const result = await window.kleverWeb.broadcastTransactions([signedTx]);
  return extractTxHash(result);
}

// ── Revoke Permission ───────────────────────────────────────────────────────

/**
 * Revoke the bot by rebuilding the permissions list without it.
 *
 * KleverChain UpdateAccountPermission replaces ALL permissions, so this function:
 *   1. Fetches the account's current permissions — and stops if that read fails
 *   2. Reproduces the owner permission (type 0) verbatim, first in the list
 *   3. Reproduces every other permission verbatim, except the bot's
 *   4. Submits the new list, effectively removing the bot
 *
 * If only the owner permission remains, the account is reset to its default state.
 *
 * Removes EVERY permission the bot signs, not just one: an account may hold
 * more than one, and leaving a second behind would keep the bot able to act.
 * Pass `botAddress` to get that behaviour; without it the function falls back
 * to matching the single id, which is only correct on accounts known to hold
 * exactly one.
 *
 * @param permissionId - On-chain ID of the permission to revoke (fallback)
 * @param botAddress - Revoke every permission this address signs
 * @returns Transaction hash
 * @throws PermissionUpdateError when permissions cannot be read or the owner
 *   permission needs more than the connected key's signature
 */
export async function revokePermission(
  permissionId: number,
  botAddress?: string
): Promise<string> {
  if (!window.kleverWeb) {
    throw new Error("Klever Wallet not detected");
  }

  const ownerAddress = await window.kleverWeb.getWalletAddress();

  const current = await fetchRawPermissions(KLEVER_API_URL, ownerAddress);
  const permissions = buildRevokePermissions(current, ownerAddress, permissionId, botAddress);

  const unsignedTx = await window.kleverWeb.buildTransaction(
    [
      {
        type: TX_TYPE_UPDATE_ACCOUNT_PERMISSION,
        payload: { permissions },
      },
    ],
    undefined,
    { permID: ownerPermissionId(current) }
  );

  const signedTx = await window.kleverWeb.signTransaction(unsignedTx);
  const result = await window.kleverWeb.broadcastTransactions([signedTx]);
  return extractTxHash(result);
}

// ── Restore Owner Permission (self-recovery) ────────────────────────────────

/**
 * Recovery: restore owner permission that was accidentally overwritten.
 * Resets the account to owner-only (no delegated permissions).
 * Signs with whatever owner-type permission still exists on the account.
 *
 * @returns Transaction hash
 */
export async function restoreOwnerPermission(): Promise<string> {
  if (!window.kleverWeb) {
    throw new Error("Klever Wallet not detected");
  }

  const ownerAddress = await window.kleverWeb.getWalletAddress();

  // Fetch current permissions to find which ID has type=0 (real owner)
  const res = await fetch(`${KLEVER_API_URL}/v1.0/address/${ownerAddress}`);
  if (!res.ok) throw new Error("Failed to fetch account data");
  const json = await res.json();
  const currentPerms = json.data?.account?.permissions as Array<{
    id: number; type: number;
  }> | undefined;

  const ownerPerm = currentPerms?.find((p) => p.type === 0);
  if (!ownerPerm) throw new Error("No owner permission found — account may be unrecoverable");
  const signingPermId = ownerPerm.id;

  // Rebuild: only owner — resets account to default (no extra permissions)
  const unsignedTx = await window.kleverWeb.buildTransaction(
    [
      {
        type: TX_TYPE_UPDATE_ACCOUNT_PERMISSION,
        payload: {
          permissions: [
            {
              type: 0,
              threshold: 1,
              operations: "",
              permissionName: "",
              signers: [{ address: ownerAddress, weight: 1 }],
            },
          ],
        },
      },
    ],
    undefined,
    { permID: signingPermId }
  );

  const signedTx = await window.kleverWeb.signTransaction(unsignedTx);
  const result = await window.kleverWeb.broadcastTransactions([signedTx]);
  return extractTxHash(result);
}

// ── Restore Owner For Another Account (remote recovery) ─────────────────────

/**
 * Remote recovery: restore owner permission on a DIFFERENT account.
 * The connected wallet must be listed as the owner signer on the target account.
 *
 * Use case: User transferred owner to address A, now connects with A
 * to restore ownership back to the target account.
 *
 * Technical detail: The Klever Extension's buildTransaction ignores the `sender`
 * option — it always uses the connected wallet. We work around this by building
 * a template TX, then patching RawData.Sender/Nonce/PermissionID before signing.
 * signTransaction re-serializes RawData and computes the correct hash.
 *
 * @param targetAddress - The account whose owner permission should be restored
 * @returns Transaction hash
 */
export async function restoreOwnerForAccount(targetAddress: string): Promise<string> {
  if (!window.kleverWeb) throw new Error("Klever Wallet not detected");

  const signerAddress = await window.kleverWeb.getWalletAddress();
  if (signerAddress === targetAddress) {
    throw new Error("Target address is the same as the connected wallet. Use restoreOwnerPermission() instead.");
  }

  // Fetch target account's permissions from Explorer API
  const res = await fetch(`${KLEVER_API_URL}/v1.0/address/${targetAddress}`);
  if (!res.ok) throw new Error("Failed to fetch target account data");
  const json = await res.json();
  const perms = json.data?.account?.permissions as Array<{
    id: number; type: number;
    signers?: Array<{ address: string; weight: number }>;
  }> | undefined;

  if (!perms || perms.length === 0) {
    throw new Error("Target account has no permissions configured");
  }

  // Find the owner permission (type=0) where the connected wallet is a signer
  const ownerPerm = perms.find(
    (p) => p.type === 0 && p.signers?.some((s) => s.address === signerAddress)
  );
  if (!ownerPerm) {
    throw new Error(
      `Your wallet (${signerAddress.slice(0, 12)}...) is not listed as an owner signer on the target account.`
    );
  }

  // Step 1: Build TX using extension (connected wallet as sender)
  const templateTx = await window.kleverWeb.buildTransaction(
    [
      {
        type: TX_TYPE_UPDATE_ACCOUNT_PERMISSION,
        payload: {
          permissions: [
            {
              type: 0,
              threshold: 1,
              operations: "",
              permissionName: "",
              signers: [{ address: targetAddress, weight: 1 }],
            },
          ],
        },
      },
    ],
  );

  // Step 2: Patch RawData with correct sender/nonce/permID
  const nonceRes = await fetch(`${KLEVER_NODE_URL}/address/${targetAddress}`);
  if (!nonceRes.ok) throw new Error("Failed to fetch target account from node");
  const nonceJson = await nonceRes.json();
  const targetAccount = nonceJson.data?.account;
  if (!targetAccount) throw new Error("Target account not found on node");

  const tx = templateTx as Record<string, unknown>;
  const rawData = tx.RawData as Record<string, unknown>;
  rawData.Sender = targetAccount.Address; // base64-encoded 32 bytes
  rawData.Nonce = targetAccount.Nonce ?? 0;
  rawData.PermissionID = ownerPerm.id;

  // Step 3: Sign and broadcast
  const signedTx = await window.kleverWeb.signTransaction(tx);
  const result = await window.kleverWeb.broadcastTransactions([signedTx]);
  return extractTxHash(result);
}
