# Changelog

## 0.1.0 — 2026-07-19

### Hardening
- Persist `accountId` in `.aft/state.json`; refuse destroy/rollback on wrong AWS profile
- Checkpoint state during deploy so partial stacks remain destroyable (`aft destroy --yes`)
- Hard-block static ↔ SSR mode switch without destroy first
- Reject `--env` for Next.js SSR (production-only until env parity)
- Wait for DynamoDB `DELETING` before destroy verify; treat deleting tables as gone
- Dry-run / deploy print plain-language AWS resource plan (S3, CloudFront, and for SSR: Lambda, DynamoDB, SQS, IAM)

### Added
- Deploy static / SPA sites to **your** AWS account (S3 + CloudFront + OAC)
- Next.js SSR via OpenNext (Lambda Function URLs + IAM + CloudFront OAC)
- **Immutable deploy URLs** (`/d/{depId}/`) + **`aft rollback`** (static / SPA)
- **Named environments** (`aft deploy --env staging` → `/e/staging/`)
- Hardened **`aft destroy`**: also removes OACs + CloudFront Functions; survives deleted S3 origins
- **Destroy verify**: live AWS inventory before confirm + after teardown (only archives when clean)
- Local workset: `aft ui` + `~/.aft/aft.sqlite` (deploy history, inventory, cost estimates)
- Per-deploy Deployment Summary (assets, functions, ISR, env count)
- Env loading from `.env*` + optional `aft.json.env`
- CDN preflight for unverified AWS accounts (fail before creating storage)
- One-click destroy in workset UI (type project name to confirm)
- Shared `aft destroy` teardown for static + SSR stacks
- Clack-based CLI UX (intro / spinners / notes)

### Notes
- Requires **Node 22+** (nvm: `nvm use` — see `.nvmrc`)
- Unique URLs + rollback are static / SPA only (SSR later)
- Custom domains deferred
- npm package name / publish TBD
