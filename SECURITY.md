# Security Model

## Threat Model

The core security question: **Can the bot steal user funds?**

**Answer: No.** The bot receives a User permission (type 1) whose bitmask lists
only the contract types the user enabled. Four can appear, and no others:

- **Claim (type 9)** — collect accumulated staking rewards
- **Freeze (type 4)** — re-stake tokens, for the auto-reinvest feature
- **Delegate (type 6)** — point a staked bucket at a different validator
- **Undelegate (type 7)** — granted together with Delegate

None of them moves value off the account or out of staking.

### What the bot CANNOT do — in any configuration

| Operation | Type | Protected? |
|-----------|------|-----------|
| Transfer | 0 | **YES** — bot cannot send tokens anywhere |
| Unfreeze | 5 | **YES** — bot cannot unstake tokens |
| Withdraw | 8 | **YES** — bot cannot withdraw unfrozen tokens |
| UpdateAccountPermission | 22 | **YES** — bot cannot escalate its own privileges |

Unstaking and withdrawing are deliberately excluded together: without both, no
sequence of permitted operations moves funds anywhere the owner did not already
put them.

### Why Freeze is included

The Freeze permission enables the **auto-reinvest** feature: when the bot claims
rewards, it can immediately re-stake them into the same asset. Without Freeze,
claimed rewards would sit idle in the account.

Freeze only **locks** tokens into staking — it cannot move them off the account.
The bot never freezes on its own initiative; it re-stakes only what it just
claimed, and only for tokens the user enabled reinvest on.

### Why Delegate and Undelegate can be included

Auto-delegation moves a staked bucket between validators to improve its yield.
Delegation only decides **who validates** a stake — the tokens stay frozen in
the owner's account throughout, and the bucket is never unstaked.

The worst a compromised bot key could do with these bits is leave a stake with a
poor validator, or unassigned. That costs rewards, not principal, and only until
the owner revokes — which they can do with their own key, directly from a
wallet, without using Klever Pocket.

These bits are granted only if the user enables auto-delegation. Most accounts
never carry them.

## Permission Lifecycle

### Grant Flow

```
User connects wallet
  → App calls grantClaimPermission(botAddress)
    → Fetches current permissions from chain
    → Builds new permissions list:
        [0] Owner (type 0) — user's full access, PRESERVED
        [1..N-1] Existing user perms — PRESERVED
        [N] Bot (type 1) — Claim+Freeze only, NEW
    → User signs with their wallet
    → Transaction broadcast to KleverChain
```

### Revoke Flow

```
User clicks "Revoke Permission"
  → App calls revokePermission(botPermId)
    → Fetches current permissions from chain
    → Builds new permissions list WITHOUT the bot:
        [0] Owner (type 0) — PRESERVED
        [1..N] Other user perms — PRESERVED
        Bot permission — EXCLUDED
    → User signs with their wallet
    → Transaction broadcast to KleverChain
```

### Recovery Flow

If permissions get corrupted (e.g. owner accidentally overwritten):

```
User clicks "Repair My Account"
  → App calls restoreOwnerPermission()
    → Finds the owner permission (type 0) on-chain
    → Rebuilds with ONLY the owner permission
    → User signs → account reset to default state
```

## On-Chain Verification

Anyone can verify an account's permissions using the KleverChain Explorer API:

```bash
curl https://api.mainnet.klever.org/v1.0/address/{ADDRESS} | jq '.data.account.permissions'
```

Example response for an account with bot permission:

```json
[
  {
    "id": 0,
    "type": 0,
    "permissionName": "",
    "operations": "",
    "signers": [{ "address": "klv1owner...", "weight": 1 }]
  },
  {
    "id": 1,
    "type": 1,
    "permissionName": "AutoClaim",
    "operations": "100200000000",
    "signers": [{ "address": "klv1bot...", "weight": 1 }]
  }
]
```

Key things to verify:
- `type: 0` (Owner) has the **user's address** as signer with `operations: ""` (full access)
- `type: 1` (Bot) has `operations: "100200000000"` — decode this to confirm only Claim+Freeze
- The bot address should match the published bot address

## Bitmask Reference

Full KleverChain operations bitmask mapping:

```
Bit  0: Transfer                  Bit 12: SetAccountName
Bit  1: CreateAsset               Bit 13: Proposal
Bit  2: CreateValidator           Bit 14: Vote
Bit  3: ValidatorConfig           Bit 15: ConfigITO
Bit  4: Freeze          ← GRANTED Bit 16: SetITOPrices
Bit  5: Unfreeze                  Bit 17: Buy
Bit  6: Delegate                  Bit 18: Sell
Bit  7: Undelegate                Bit 19: CancelMarketOrder
Bit  8: Withdraw                  Bit 20: CreateMarketplace
Bit  9: Claim            ← GRANTED Bit 21: ConfigMarketplace
Bit 10: Unjail                    Bit 22: UpdateAccountPermission
Bit 11: AssetTrigger              Bit 23: Deposit
                                  Bit 24: ITOTrigger
```

Only bits 4 (Freeze) and 9 (Claim) are set in `100200000000`.

## Reporting Security Issues

If you discover a security vulnerability, please report it responsibly by contacting the team directly rather than opening a public issue.
