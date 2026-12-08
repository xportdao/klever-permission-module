# KleverChain Permission Module

Open-source permission management module used by [Klever Pocket](https://xpocket.app) for delegated staking operations on KleverChain.

**This is the exact code running in production** — published for full transparency so users can verify what permissions the bot receives and that they retain complete control over their accounts.

## What This Module Does

Klever Pocket uses a bot to act on staking positions for users. To do this, the bot needs a **scoped permission** on the user's account. The user chooses which capabilities to grant, and the permission's bitmask contains only those.

This module handles:

| Function | Purpose |
|----------|---------|
| `grantClaimPermission` | Grant the bot its single scoped permission |
| `revokePermission` | Remove every permission the bot signs (user keeps full control) |
| `restoreOwnerPermission` | Recovery: reset account to owner-only |
| `restoreOwnerForAccount` | Remote recovery for transferred ownership |
| `fetchAccountPermissions` | Read and decode all account permissions |
| `findBotPermissionId` | Find the bot's permission ID on an account |
| `isBotPermissionOutdated` | Check if bot permission needs upgrading |

## Security Guarantees

### 1. The bot can only do what the user enabled

The bot holds **one** permission whose bitmask is composed from what the user enabled. There is no single fixed mask — check the bits, not a string. Masks seen in production:

| Mask | Capabilities |
|---|---|
| `000200000000` | Claim — legacy, predates auto-reinvest |
| `100200000000` | Claim + Freeze |
| `d00200000000` | Claim + Freeze + Delegate + Undelegate |
| `c00000000000` | Delegate + Undelegate only |

The capabilities that can appear, and no others:

| Bit | Operation | Purpose | When granted |
|-----|-----------|---------|--------------|
| 4 | **Freeze** | Re-stake claimed rewards | Auto-reinvest enabled |
| 6 | **Delegate** | Point a stake at another validator | Auto-delegation enabled |
| 7 | **Undelegate** | Companion to Delegate | Auto-delegation enabled |
| 9 | **Claim** | Collect staking rewards | Auto-claim enabled |

The bot **CANNOT**, under any configuration:
- Transfer tokens (bit 0)
- Unfreeze/unstake tokens (bit 5)
- Withdraw (bit 8)
- Modify account permissions (bit 22)\*
- Or perform any other operation

\* Enforced by the network. Before klever-go v1.7.20 (fork at epoch 5911,
2026-07-18) a flaw in a VM built-in let a smart contract rewrite another
account's permissions regardless of its mask
([GHSA-97cv-x867-6xhm](https://github.com/klever-io/klever-go/security/advisories/GHSA-97cv-x867-6xhm),
CVE-2026-82405). The network fixed it; nothing in this module could.

Nothing in that list can move funds off the account or out of staking. The most
any granted combination permits is leaving a stake assigned to a different
validator, or unassigned — and the owner can revoke the whole permission with
their own key at any time, from a wallet, without using Klever Pocket.

What a compromised bot key *could* still do, within those bits: sign permitted
transactions whose network fees are paid by the account (a few KLV each), and,
where Freeze is granted, lock liquid balance into staking, which the owner then
has to unfreeze and wait out. Neither moves funds to anyone else; both stop the
moment the owner revokes.

### 2. Existing permissions are preserved — or nothing happens

KleverChain's `UpdateAccountPermission` replaces the **entire** permissions
list, so whatever the new list leaves out is deleted. When granting, the module:
1. Fetches ALL current permissions from the chain, and **stops** if that read
   fails or the response is malformed — a failed read is never taken for an
   account with no permissions
2. Reproduces the owner permission (type 0) **verbatim** — threshold and every
   signer, backup keys included — as the first entry
3. Reproduces every other permission the bot does not sign verbatim (e.g.
   multisig, other services)
4. Appends the bot permission at the end, replacing any it already held

The wallet collects one signature, so an account whose owner permission needs
more than the connected key's weight is refused with a message rather than sent
a transaction that fails or narrows the owner. Every permission is also checked
for a positive threshold, positive weights and a reachable threshold. See
[update.ts](src/update.ts).

### 3. The user can revoke at any time

Revoking removes every permission the bot signs and keeps everything else intact:
1. Fetches current permissions, and stops if that read fails
2. Rebuilds the list **without** any permission the bot signs
3. Owner and other permissions are reproduced verbatim

If the bot permission was the only extra one, the account returns to its default state (owner-only).

### 4. No private keys are stored

All transactions are built and signed through the Klever Web SDK (`window.kleverWeb`). The user's wallet signs every transaction — no private keys are ever transmitted or stored by the service.

### 5. The user is always the owner

The owner permission (type 0, full access) is **always** reproduced verbatim as the first entry. The owner can override any delegated permission, including revoking the bot.

## How the Operations Bitmask Works

KleverChain uses a hex-encoded bitmask where each bit represents a contract type:

```
Bitmask: "100200000000"

Byte 0: "10" = 0x10 = 00010000 → bit 4 = Freeze ✓
Byte 1: "02" = 0x02 = 00000010 → bit 9 (byte1 bit1) = Claim ✓
Byte 2: "00" = no operations
Byte 3: "00" = no operations
Byte 4: "00" = no operations
Byte 5: "00" = no operations
```

You can verify this yourself using the `decodeOperations` function:

```typescript
import { decodeOperations } from "./src/types";

decodeOperations("100200000000");
// → ["Freeze", "Claim"]

decodeOperations("", 0); // Owner: the chain ignores its mask
// → ["All operations"]

decodeOperations(""); // User with an empty mask: allowed nothing
// → ["None"]
```

## File Structure

```
src/
├── index.ts      # Re-exports all public functions and types
├── types.ts      # ChainPermission type, bitmask constants, decoder
├── queries.ts    # Read-only functions (safe for server & client)
├── update.ts     # Pure builders for the new permission set + the safe chain read
└── mutations.ts  # Write functions (browser-only, require Klever SDK)
```

## On-Chain Verification

You don't need to trust our code at all. KleverChain is a public blockchain — anyone can independently verify what permissions the bot actually has on any account.

### Step 1: Query your account permissions

```bash
curl -s https://api.mainnet.klever.org/v1.0/address/YOUR_ADDRESS | jq '.data.account.permissions'
```

### Step 2: Check the bot's permission entry

Look for a permission with `"type": 1` (User) and `"permissionName": "AutoClaim"`:

```json
{
  "id": 1,
  "type": 1,
  "permissionName": "AutoClaim",
  "operations": "100200000000",
  "signers": [{ "address": "klv1bot...", "weight": 1 }]
}
```

### Step 3: Decode the operations bitmask

Decode the `operations` field and check it contains only capabilities you
enabled. `globalBit = byteIndex * 8 + bitWithinByte`:

```
Byte 0: "10" = 0x10 = bit 4 set → Freeze
        "40" = 0x40 = bit 6 set → Delegate
        "80" = 0x80 = bit 7 set → Undelegate
        "d0" = 0xd0 = bits 4, 6, 7 → Freeze + Delegate + Undelegate
Byte 1: "02" = 0x02 = bit 1 set → Claim (bit 9 globally)
Bytes 2-5: "00000000" → nothing else
```

Or use the module: `decodeOperations("d00200000000")` returns
`["Freeze", "Delegate", "Undelegate", "Claim"]`.

**Any bit outside 4, 6, 7 and 9 means the permission has been tampered with** —
in particular bit 0 (Transfer), 5 (Unfreeze), 8 (Withdraw) or 22
(UpdateAccountPermission). Klever Pocket never requests those.

### Step 4: Verify the owner permission is intact

Your account must have a `"type": 0` (Owner) permission with **your address** as the signer and `"operations": ""` (empty = full access):

```json
{
  "id": 0,
  "type": 0,
  "operations": "",
  "signers": [{ "address": "YOUR_ADDRESS", "weight": 1 }]
}
```

This confirms you retain full control and can revoke the bot at any time.

### Using KleverScan

You can also verify permissions visually at:
```
https://kleverscan.org/account/YOUR_ADDRESS
```

Navigate to the **Permissions** tab to see all account permissions with decoded operation names.

## Verifying This Is the Production Code

You can compare this module against the running Klever Pocket application:

1. The permission module in the main app imports from `src/lib/klever/permissions.ts`
2. That file re-exports from `api.ts` (queries) and `web.ts` (mutations)
3. The functions in this repository are extracted 1:1 from those files

The only differences are:
- Removed non-permission functions (Transfer, Freeze, Delegate, etc.)
- Made API URLs explicit constants instead of `process.env` references
- Added comprehensive documentation

## License

MIT — see [LICENSE](LICENSE).
