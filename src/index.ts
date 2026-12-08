/**
 * KleverChain Permission Module
 *
 * Open-source module used by Klever Pocket (xpocket.app) for managing
 * delegated account permissions on KleverChain.
 *
 * This is the exact code running in production — published for transparency
 * so users can verify what permissions the bot receives and that they retain
 * full control over their accounts at all times.
 *
 * @see README.md for security guarantees
 * @see SECURITY.md for bitmask explanation
 */

// Types & Constants
export {
  BOT_OPERATIONS_BITMASK,
  KNOWN_BOT_MASKS,
  CONTRACT_TYPE,
  TX_TYPE_UPDATE_ACCOUNT_PERMISSION,
  OPERATION_NAMES,
  decodeOperations,
} from "./types";
export type { ChainPermission } from "./types";

// Query functions (read-only, safe for server & client)
export {
  maskGrants,
  maskGrantsClaim,
  maskGrantsFreeze,
  maskGrantsDelegate,
  findBotPermIdInList,
  findBotDelegationPermId,
  isBotPermissionOutdated,
  findBotPermissionId,
  fetchAccountPermissions,
} from "./queries";

// Permission-set builders (pure) and the safe chain read they rely on
export {
  buildGrantPermissions,
  buildRevokePermissions,
  readAccountPermissions,
  fetchRawPermissions,
  ownerPermissionId,
  PermissionUpdateError,
  BOT_PERMISSION_NAME,
} from "./update";
export type { RawChainPermission, PermissionEntry } from "./update";

// Mutation functions (browser-only, require Klever Web SDK)
export {
  grantClaimPermission,
  revokePermission,
  restoreOwnerPermission,
  restoreOwnerForAccount,
} from "./mutations";
