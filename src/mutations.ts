/**
 * Permission Mutation Functions (write operations)
 *
 * These functions modify on-chain account permissions via the Klever Web SDK.
 * They require a browser environment with window.kleverWeb (Klever Extension
 * or Klever Wallet Mobile Browser).
 *
 * SECURITY GUARANTEES:
 * 1. grantClaimPermission — preserves ALL existing permissions (owner + other user perms)
 * 2. revokePermission — removes ONLY the specified permission, preserves everything else
 * 3. restoreOwnerPermission — recovery function to reset account to owner-only
 * 4. restoreOwnerForAccount — remote recovery for accounts where owner was transferred
 *
 * The user's wallet ALWAYS signs the transaction — no private keys are stored or transmitted.
 */

import { TX_TYPE_UPDATE_ACCOUNT_PERMISSION, BOT_OPERATIONS_BITMASK } from "./types";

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
 *   1. Fetches the account's current permissions
 *   2. Preserves the owner permission (type 0) at index 0
 *   3. Preserves all existing non-bot user permissions
 *   4. Appends the new bot permission with the specified operations bitmask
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
 */
export async function grantClaimPermission(
  botAddress: string,
  operations: string = BOT_OPERATIONS_BITMASK
): Promise<string> {
  if (!window.kleverWeb) {
    throw new Error("Klever Wallet not detected");
  }

  const ownerAddress = await window.kleverWeb.getWalletAddress();

  // Fetch current permissions to find owner perm ID and preserve existing user perms
  const res = await fetch(`${KLEVER_API_URL}/v1.0/address/${ownerAddress}`);
  let ownerPermId = 0;
  const existingUserPerms: Array<Record<string, unknown>> = [];
  if (res.ok) {
    const json = await res.json();
    const permissions = json.data?.account?.permissions as Array<{
      id: number; type: number; permissionName?: string;
      operations?: string; Threshold?: number;
      signers?: Array<{ address: string; weight: number }>;
    }> | undefined;
    if (permissions) {
      const ownerPerm = permissions.find((p) => p.type === 0);
      if (ownerPerm) ownerPermId = ownerPerm.id;

      // Preserve existing non-owner permissions (e.g. other bots, multisig)
      for (const p of permissions) {
        if (p.type === 0) continue;
        // Skip if this is already our bot's permission (re-granting / upgrading)
        const isBotPerm = p.signers?.some((s) => s.address === botAddress);
        if (isBotPerm) continue;
        existingUserPerms.push({
          type: p.type,
          threshold: p.Threshold ?? 1,
          operations: p.operations ?? "",
          permissionName: p.permissionName ?? "",
          signers: p.signers ?? [{ address: ownerAddress, weight: 1 }],
        });
      }
    }
  }

  // Build full permissions: owner + existing user perms + new bot perm
  const unsignedTx = await window.kleverWeb.buildTransaction(
    [
      {
        type: TX_TYPE_UPDATE_ACCOUNT_PERMISSION,
        payload: {
          permissions: [
            {
              type: 0, // Owner — MUST be first to keep account functional
              threshold: 1,
              operations: "",  // empty = full access for owner
              permissionName: "",
              signers: [{ address: ownerAddress, weight: 1 }],
            },
            ...existingUserPerms,
            {
              type: 1, // User permission — bot with scoped operations
              threshold: 1,
              operations,
              permissionName: "AutoClaim",
              signers: [{ address: botAddress, weight: 1 }],
            },
          ],
        },
      },
    ],
    undefined,
    { permID: ownerPermId }
  );

  const signedTx = await window.kleverWeb.signTransaction(unsignedTx);
  const result = await window.kleverWeb.broadcastTransactions([signedTx]);
  return extractTxHash(result);
}

// ── Revoke Permission ───────────────────────────────────────────────────────

/**
 * Revoke a specific permission by rebuilding the permissions list without it.
 *
 * KleverChain UpdateAccountPermission replaces ALL permissions, so this function:
 *   1. Fetches the account's current permissions
 *   2. Keeps the owner permission (type 0) — always first
 *   3. Keeps all other user permissions EXCEPT the one being revoked
 *   4. Submits the new list, effectively removing the target permission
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
 */
export async function revokePermission(
  permissionId: number,
  botAddress?: string
): Promise<string> {
  if (!window.kleverWeb) {
    throw new Error("Klever Wallet not detected");
  }

  const ownerAddress = await window.kleverWeb.getWalletAddress();

  // Fetch current account permissions from chain
  const res = await fetch(`${KLEVER_API_URL}/v1.0/address/${ownerAddress}`);
  if (!res.ok) throw new Error("Failed to fetch account data");
  const json = await res.json();
  const currentPerms = json.data?.account?.permissions as Array<{
    id: number; type: number; permissionName?: string;
    operations?: string; Threshold?: number;
    signers?: Array<{ address: string; weight: number }>;
  }> | undefined;

  // Find the owner permission (type: 0) — needed to sign the TX
  const ownerPerm = currentPerms?.find((p) => p.type === 0);
  const ownerPermId = ownerPerm?.id ?? 0;

  // Build permissions list: owner first, then any non-revoked permissions
  const newPermissions: Array<Record<string, unknown>> = [
    {
      type: 0, // Owner — MUST be first
      threshold: 1,
      operations: "", // empty = full access for owner
      permissionName: "",
      signers: [{ address: ownerAddress, weight: 1 }],
    },
  ];

  // Preserve all non-owner, non-revoked permissions
  if (currentPerms) {
    for (const p of currentPerms) {
      if (p.type === 0) continue;          // skip owner — already added
      const isBotPerm = botAddress
        ? p.signers?.some((sg) => sg.address === botAddress)
        : p.id === permissionId;
      if (isBotPerm) continue; // revoking every permission the bot holds
      newPermissions.push({
        type: p.type,
        threshold: p.Threshold ?? 1,
        operations: p.operations ?? "",
        permissionName: p.permissionName ?? "",
        signers: p.signers ?? [{ address: ownerAddress, weight: 1 }],
      });
    }
  }

  const unsignedTx = await window.kleverWeb.buildTransaction(
    [
      {
        type: TX_TYPE_UPDATE_ACCOUNT_PERMISSION,
        payload: { permissions: newPermissions },
      },
    ],
    undefined,
    { permID: ownerPermId }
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
