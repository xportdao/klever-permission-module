/**
 * Pure builders for `UpdateAccountPermission` — the part of grant and revoke
 * that decides what the account's permission set will be afterwards.
 *
 * The transaction replaces the ENTIRE permission set, so whatever this module
 * leaves out is deleted from the account. Two rules follow:
 *
 * 1. Never build from a read that cannot be trusted. A failed or malformed
 *    Explorer response must stop the operation, not stand in for "the account
 *    has no other permissions" — that once meant a single HTTP error wiped
 *    every other permission on the account for a ~1002 KLV fee.
 * 2. Reproduce what is kept verbatim, the owner permission included. Owner used
 *    to be rebuilt as 1-of-1 with the connected key, which silently dropped any
 *    backup owner key.
 *
 * Pure so every rule is testable without a wallet or a chain. Used by
 * `grantClaimPermission` and `revokePermission` in mutations.ts.
 */

/** A permission as the Explorer API returns it (`/v1.0/address/{addr}`). */
export interface RawChainPermission {
  id?: number;
  type?: number;
  permissionName?: string;
  operations?: string;
  /** The Explorer spells it with a capital T; lowercase is accepted too. */
  Threshold?: number;
  threshold?: number;
  signers?: Array<{ address: string; weight?: number }>;
}

/** One entry of the `permissions` payload sent to `UpdateAccountPermission`. */
export interface PermissionEntry {
  type: number;
  threshold: number;
  operations: string;
  permissionName: string;
  signers: Array<{ address: string; weight: number }>;
}

/** Name of the bot's permission on chain. */
export const BOT_PERMISSION_NAME = "AutoClaim";

/** Thrown when an update would be unsafe to build; the message is user-facing. */
export class PermissionUpdateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermissionUpdateError";
  }
}

/**
 * Extract the permission list from an Explorer account response, or throw.
 *
 * An account that never changed its permissions comes back as `[]`, which is a
 * real answer. A missing account, a missing field or `null` is not — treating
 * any of them as "no permissions" is exactly how a failed read turns into a
 * destructive write.
 */
export function readAccountPermissions(json: unknown, address: string): RawChainPermission[] {
  const account = (json as { data?: { account?: { permissions?: unknown } } } | null)?.data?.account;
  if (!account) {
    throw new PermissionUpdateError(
      `Could not read account ${address} from the Klever API. Nothing was changed — please try again.`
    );
  }
  if (!Array.isArray(account.permissions)) {
    throw new PermissionUpdateError(
      `The Klever API returned no permission list for ${address}. Nothing was changed — please try again.`
    );
  }
  const permissions = account.permissions as RawChainPermission[];
  // Without a type an entry cannot be told apart from the owner; copying it
  // under a guessed type could mint a second owner.
  if (permissions.some((p) => typeof p?.type !== "number")) {
    throw new PermissionUpdateError(
      `The Klever API returned a permission without a type for ${address}. Nothing was changed — please try again.`
    );
  }
  return permissions;
}

/** Fetch an account's permission list from the Explorer API, or throw. */
export async function fetchRawPermissions(
  apiUrl: string,
  address: string
): Promise<RawChainPermission[]> {
  const res = await fetch(`${apiUrl}/v1.0/address/${address}`);
  if (!res.ok) {
    throw new PermissionUpdateError(
      `The Klever API answered ${res.status} while reading ${address}. Nothing was changed — please try again.`
    );
  }
  return readAccountPermissions(await res.json(), address);
}

function thresholdOf(p: RawChainPermission): number {
  return p.Threshold ?? p.threshold ?? 1;
}

/** Copy a permission as it is on chain; only absent fields get defaults. */
function copyVerbatim(p: RawChainPermission): PermissionEntry {
  return {
    type: p.type as number, // guaranteed by readAccountPermissions
    threshold: thresholdOf(p),
    operations: p.operations ?? "",
    permissionName: p.permissionName ?? "",
    signers: (p.signers ?? []).map((s) => ({ address: s.address, weight: s.weight ?? 1 })),
  };
}

/**
 * A permission the chain would reject or that could never be satisfied.
 * Since klever-go v1.7.20 the chain itself refuses a non-positive threshold and
 * zero-weight signers; checking here stops the wallet from being asked to sign
 * a transaction that fails, and catches a permission no one could ever use.
 */
function invalidReason(e: PermissionEntry): string | null {
  if (e.signers.length === 0) return "has no signers";
  if (!(e.threshold > 0)) return `has threshold ${e.threshold}`;
  if (e.signers.some((s) => !(s.weight > 0))) return "has a signer with zero weight";
  const total = e.signers.reduce((sum, s) => sum + s.weight, 0);
  if (total < e.threshold) return `needs ${e.threshold} but its signers add up to ${total}`;
  return null;
}

/**
 * The owner permission to submit, reproduced verbatim.
 *
 * The wallet collects exactly one signature, so the update can only go through
 * if the connected key alone meets the owner threshold. Anything else is a
 * multisig owner, which this flow must not touch: refuse with a clear message
 * rather than build a transaction that either fails or narrows the owner.
 */
function ownerEntry(existing: RawChainPermission[], account: string): PermissionEntry {
  const owner = existing.find((p) => p.type === 0);
  if (!owner) {
    if (existing.length > 0) {
      throw new PermissionUpdateError(
        "This account has permissions but no owner permission. It needs recovery, not a permission change."
      );
    }
    // No custom permissions yet: the account's own key is the implicit owner.
    return {
      type: 0,
      threshold: 1,
      operations: "",
      permissionName: "",
      signers: [{ address: account, weight: 1 }],
    };
  }

  const entry = copyVerbatim(owner);
  const mine = entry.signers.find((s) => s.address === account);
  if (!mine) {
    throw new PermissionUpdateError(
      "The connected wallet is not a signer of this account's owner permission, so it cannot change permissions."
    );
  }
  if (mine.weight < entry.threshold) {
    throw new PermissionUpdateError(
      `This account's owner permission needs ${entry.threshold} signature weight and the connected key carries ` +
      `${mine.weight}. Klever Pocket collects a single signature, so change permissions on this account from a multisig tool.`
    );
  }
  return entry;
}

function isSignedBy(p: RawChainPermission, address: string): boolean {
  return p.signers?.some((s) => s.address === address) ?? false;
}

function assertAllValid(entries: PermissionEntry[]): PermissionEntry[] {
  entries.forEach((e, i) => {
    const reason = invalidReason(e);
    if (reason) {
      const label = e.permissionName || (e.type === 0 ? "Owner" : `#${i}`);
      throw new PermissionUpdateError(`Permission "${label}" ${reason}. Nothing was changed.`);
    }
  });
  return entries;
}

/**
 * Permission set after granting the bot `operations`.
 *
 * Owner first, every other permission the bot does not sign verbatim in its
 * original order, then the bot's single permission last. Any permission the bot
 * already signs is replaced — re-granting is how capabilities are changed.
 */
export function buildGrantPermissions(
  existing: RawChainPermission[],
  account: string,
  botAddress: string,
  operations: string
): PermissionEntry[] {
  const owner = ownerEntry(existing, account);
  const kept = existing
    .filter((p) => p.type !== 0 && !isSignedBy(p, botAddress))
    .map(copyVerbatim);
  return assertAllValid([
    owner,
    ...kept,
    {
      type: 1,
      threshold: 1,
      operations,
      permissionName: BOT_PERMISSION_NAME,
      signers: [{ address: botAddress, weight: 1 }],
    },
  ]);
}

/**
 * Permission set after revoking the bot.
 *
 * Removes every permission the bot signs — accounts from the two-slot period
 * hold two. Without a bot address it falls back to the single `permissionId`,
 * which is only correct on accounts known to hold exactly one.
 */
export function buildRevokePermissions(
  existing: RawChainPermission[],
  account: string,
  permissionId: number,
  botAddress?: string
): PermissionEntry[] {
  const owner = ownerEntry(existing, account);
  const kept = existing
    .filter((p) => p.type !== 0)
    .filter((p) => (botAddress ? !isSignedBy(p, botAddress) : p.id !== permissionId))
    .map(copyVerbatim);
  return assertAllValid([owner, ...kept]);
}

/** The id of the owner permission, which must sign an update. */
export function ownerPermissionId(existing: RawChainPermission[]): number {
  return existing.find((p) => p.type === 0)?.id ?? 0;
}
