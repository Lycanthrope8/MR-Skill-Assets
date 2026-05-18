# MR-Skill-Assets

Skill content for the **Safe Agentic Blockchain Governance for Multi-User Mixed Reality** journal-extension prototype.

This repository contains **no executable services** and **no credentials**. It is content (Markdown, JSON, YAML, JSONL) that the [`MR-Skill-Runtime`](https://github.com/Lycanthrope8/MR-Skill-Runtime) edge service loads at startup to interpret natural-language MR governance requests.

> **Design principle:** *The LLM prepares. The gateway validates. The chaincode enforces. The ledger records.* These assets only guide the "prepare" step. All enforcement lives in [`MR-Anchor-Registry`](https://github.com/Lycanthrope8/MR-Anchor-Registry) (gateway + chaincode + audit chaincode).

---

## What's here

```
MR-Skill-Assets/
├── README.md                                 (this file)
└── spatial-governance-skill/
    ├── SKILL.md                              ← Level-1 prompt instructions
    ├── manifest.json                         ← skill metadata + asset list
    ├── assets/
    │   ├── chaincode_interface.json          ← approved function catalogue
    │   ├── endorsement_policy.yaml           ← who can do what
    │   ├── lifecycle_rules.md                ← anchor state machine
    │   ├── risk_tiers.yaml                   ← READ_ONLY/WRITE_LOW/...
    │   ├── transaction_schemas/              ← strict draft-07 JSON Schemas
    │   └── examples/                         ← valid / ambiguous / adversarial JSONL
    ├── scripts/                              ← local validation utilities
    │   ├── validate_decision.js
    │   └── hash_intent.js
    └── tests/                                ← hand-labelled test cases
        ├── intent_cases.json                 (50 cases)
        └── policy_cases.json                 (25 cases)
```

Future skills will live as sibling directories (`asset-transfer-skill/` is planned for the portability evaluation, Phase 10).

---

## Why a separate repository?

The runtime that interprets requests (`MR-Skill-Runtime`) and the content that describes governance (`MR-Skill-Assets`) have different release cadences, different audiences, and different trust roles. Keeping them apart:

1. **Hash pinning is unambiguous.** Every decision recorded on-chain carries `skillManifestHash`. That hash points to a specific tag in *this* repository — content only, no runtime code mixed in. Reviewers replaying a decision can fetch the exact assets that produced it.
2. **Portability is testable.** The journal evaluation includes a portability demonstration: point the same runtime at a different skill package and show it transfers. This is a much cleaner claim when "different skill" means "different repo," not "different subdirectory."
3. **Code review of content is different from code review of code.** Adversarial exemplars, policy text, and lifecycle rules need careful linguistic review. Keeping them isolated makes that review tractable.

---

## How the edge runtime uses these assets

```bash
# On the edge laptop, alongside YOLOv11Server:
cd /opt/edge-services
git clone https://github.com/Lycanthrope8/MR-Skill-Runtime.git
git clone --branch v0.1.0 \
    https://github.com/Lycanthrope8/MR-Skill-Assets.git \
    ./MR-Skill-Runtime/skills

cd MR-Skill-Runtime
# .env: SKILL_ASSETS_PATH=./skills/spatial-governance-skill
node src/server.js
# logs at startup:
#   Skill loaded: spatial-governance-skill v0.1.0
#   skillManifestHash: sha256:<hex>
#   Listening on :5100
```

At startup, the runtime:

1. Reads `spatial-governance-skill/manifest.json` and `SKILL.md`.
2. Computes the SHA-256 of `manifest.json` → that becomes `skillManifestHash`.
3. Indexes the asset files for **progressive disclosure** (Level 1 always; Level 2 for any write; Level 3 conditionally).
4. Begins serving `/skills/interpret` requests forwarded by the cloud gateway.

Every `Decision` returned by the runtime includes `skillVersion` and `skillManifestHash`. The cloud gateway re-checks both against its allowlist and includes them in the on-chain `RecordSkillDecision` transaction.

---

## Audit provenance

The on-chain audit record (`skill-audit-registry` chaincode, in [`MR-Anchor-Registry`](https://github.com/Lycanthrope8/MR-Anchor-Registry)) stores:

```
skillId               = "spatial-governance-skill"
skillVersion          = "0.1.0"
skillManifestHash     = sha256(manifest.json)
intentHash            = sha256(canonicalised user text)
contextHash           = sha256(canonicalised grounding context)
argumentHash          = sha256(canonicalised arguments)
... + LLM provider, model, policy decision, fabric tx id
```

Given a Fabric transaction ID, an external auditor can:

1. Read the audit record from the ledger.
2. Fetch this repository at the tag matching `skillVersion`.
3. Verify `sha256(manifest.json) == skillManifestHash`.
4. Replay the validation deterministically (the schema check and policy gate are reproducible).

That replayability is *property P2* of the journal paper's safety thesis.

---

## Release discipline

| Action | Result |
|---|---|
| Edit policy / exemplars / schemas | Bump patch version in `manifest.json`, tag a new release |
| Add a new chaincode function to `chaincode_interface.json` | Bump minor version |
| Breaking change to decision contract or required fields | Bump major version |
| Add a new skill (e.g., `asset-transfer-skill/`) | Bump minor version of the skill manifest, not the repo as a whole |

The cloud gateway's allowlist of trusted `skillManifestHash` values is updated through a change-controlled process whenever a new tag is approved for deployment.

---

## What this repository does **not** contain

- API keys, private keys, certificates, or any secrets
- Executable services (no servers, no daemons)
- LLM provider code (lives in `MR-Skill-Runtime`)
- Fabric chaincode (lives in `MR-Anchor-Registry`)
- Unity code (lives in `TouchRealityAR_MetaQuest`)
- Raw user data, raw scene data, or anything privacy-sensitive

---

## License

Apache 2.0 (matching the parent project).
