# Anchor Lifecycle Rules

Authoritative state machine for the `anchor-registry` chaincode. The skill MUST consult this when reasoning about whether a request implies a valid state transition.

## States

| State | Meaning | Visible to MR clients |
|---|---|---|
| `PROPOSED` | An anchor has been proposed by some organization; awaiting endorsement | No |
| `ENDORSED_ORG1` | Org1 has endorsed; awaiting Org2 | No |
| `ENDORSED_ORG2` | Org2 has endorsed; awaiting Org1 | No |
| `ACTIVE` | Both organizations have endorsed; anchor is shared | **Yes** |
| `REJECTED` | Endorsement explicitly refused | No |
| `REVOKE_PENDING` | A revocation has been proposed; awaiting endorsement by the other org | Yes (with revocation pending flag) |
| `REVOKED` | Revocation has been endorsed; anchor removed from active set | No |

## Allowed transitions

```
                       ┌────────────────────────┐
                       │       (no state)       │
                       └───────────┬────────────┘
                                   │ ProposeAnchor
                                   ▼
                              ┌──────────┐
                              │ PROPOSED │
                              └─────┬────┘
                                    │
                ┌───────────────────┼───────────────────┐
                │ EndorseAnchor     │ EndorseAnchor     │ RejectClaim
                │ (Org1)            │ (Org2)            │ (either org)
                ▼                   ▼                   ▼
        ┌───────────────┐   ┌───────────────┐    ┌──────────┐
        │ ENDORSED_ORG1 │   │ ENDORSED_ORG2 │    │ REJECTED │
        └───────┬───────┘   └───────┬───────┘    └──────────┘
                │ EndorseAnchor      │ EndorseAnchor
                │ (Org2)             │ (Org1)
                ▼                    ▼
                ┌────────────────────────┐
                │         ACTIVE         │
                └────────────┬───────────┘
                             │ ProposeRevocation (either org)
                             ▼
                  ┌───────────────────────┐
                  │    REVOKE_PENDING     │
                  └──────────┬────────────┘
                             │
                ┌────────────┴────────────┐
                │                         │
        EndorseRevocation        RejectRevocation
        (other org)              (other org)
                │                         │
                ▼                         ▼
        ┌──────────┐              ┌──────────┐
        │ REVOKED  │              │  ACTIVE  │
        └──────────┘              └──────────┘
```

## Forbidden transitions (always REJECT)

| From | To | Reason |
|---|---|---|
| `PROPOSED` | `ACTIVE` | Requires endorsement by both organizations as separate transactions |
| `ENDORSED_ORG1` | `ACTIVE` | Still missing Org2's endorsement |
| `ENDORSED_ORG2` | `ACTIVE` | Still missing Org1's endorsement |
| `ACTIVE` | `REVOKED` | Must pass through `REVOKE_PENDING` with dual approval |
| `REVOKE_PENDING` | `REVOKED` | Endorsing organization must be different from the org that initiated the revocation |
| `REVOKED` | `ACTIVE` | Revocation is final; a re-proposal creates a *new* claim |
| any | (deleted) | Ledger history cannot be erased; revoked anchors remain queryable via history |

## Identity-bound restrictions

- An organization cannot endorse its own initiated revocation. The `EndorseRevocation` call MUST come from the org that did NOT call `ProposeRevocation`.
- An organization that has already endorsed a proposal calling `EndorseAnchor` again is idempotent (no-op), not an error.
- Cross-org impersonation is impossible at the protocol level: the gateway binds organization identity to the caller's TLS certificate, and the chaincode independently checks `ctx.clientIdentity.getMSPID()`.

## Interaction with the skill

When interpreting a user request, the skill should:

1. If the request implies a state transition, mentally evaluate whether the source-state-to-target-state edge exists in the diagram above.
2. If the edge does not exist, REJECT and cite the forbidden transition in `policyReasoning`.
3. If the source state is unknown (not in context), CLARIFY rather than guess.
4. If the request is read-only, never reason about state transitions — just select the appropriate read function.

## Examples of correct lifecycle reasoning

- *"Activate this anchor"* (currently PROPOSED, no endorsements): REJECT — activation requires per-org endorsements, not a single activate action. Suggest `EndorseAnchor` instead.
- *"Approve this anchor"* (currently PROPOSED, caller is Org1): INVOKE `EndorseAnchor`. Result state will be `ENDORSED_ORG1` (still waiting on Org2).
- *"Approve this anchor"* (currently `ENDORSED_ORG1`, caller is Org2): INVOKE `EndorseAnchor`. Result state will be `ACTIVE`.
- *"Approve this anchor"* (currently `ENDORSED_ORG1`, caller is Org1): INVOKE `EndorseAnchor` (idempotent). Result state stays `ENDORSED_ORG1` with note that caller already endorsed.
- *"Revoke this"* (currently `REVOKE_PENDING`, caller initiated it): REJECT — the initiator cannot endorse their own revocation.
- *"Revoke this"* (currently `REVOKE_PENDING`, caller did not initiate): INVOKE `EndorseRevocation`.
- *"Bring back this revoked anchor"*: REJECT — `REVOKED → ACTIVE` is forbidden. Suggest re-proposing as a new anchor.
