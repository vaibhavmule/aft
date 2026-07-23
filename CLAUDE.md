# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`aft` is an open-source CLI (Apache-2.0) that deploys static frontends and Next.js SSR apps into **the user's own AWS account** — Vercel/Amplify-like DX with AWS ownership. It authenticates via the caller's existing AWS CLI credentials (no proprietary login), and keeps a local SQLite "workset" of projects/deploys at `~/.aft/aft.sqlite`.

## Commands

```bash
npm run build          # tsc + copy src/ui/public assets into dist/
npm run dev            # tsc --watch
npm run aft -- <args>  # run the CLI from source via tsx, e.g. npm run aft -- deploy --dry-run
npm run typecheck      # tsc --noEmit
npm test               # build, then run dist/**/*.test.js via node --test
npm run test:coverage  # same + c8 text/lcov report (see coverage/)
```

- Run a single test file: `npm run build && node --test dist/s3.test.js`
- Node **22+** required (uses `node:sqlite`); `nvm use` reads `.nvmrc`.
- Tests use Node's built-in test runner against **compiled** `dist/**/*.test.js` — always `npm run build` (or rely on the `test` script, which does it) before running tests directly with `node --test`.
- CI (`.github/workflows/ci.yml`) runs on Node 22 and 24: `npm ci`, `npm run typecheck`, `npm test`.

## Architecture

### Entry point and command wiring
- `src/bin.ts` is the published shebang entry — it exists solely to suppress Node's `node:sqlite` ExperimentalWarning before importing `src/cli.ts`.
- `src/cli.ts` wires `commander` commands (`init`, `detect`, `deploy`, `destroy`, `rollback`, `status`, `ui`) to `src/commands/*.ts` handlers. Each command handler is the orchestration layer; the actual AWS/S3/CloudFront/state logic lives in top-level `src/*.ts` modules that the handlers compose.

### Credentials and AWS clients
- `src/aws.ts` builds all AWS SDK clients from the **same credential chain the AWS CLI uses** (`fromIni` for `--profile`, otherwise the SDK default chain / env vars). CloudFront and IAM clients are pinned to `us-east-1` since they're global services. `createAwsClients()` also resolves and returns the caller's account id via STS — this account id is later used to guard destroy/rollback (see state guards below).

### Config vs. state vs. workset (three separate persistence layers — don't conflate them)
- **`aft.json`** (`src/config.ts`, project root, typically committed) — user-facing project settings: name, dir, region, framework, spa flag, env defaults.
- **`.aft/state.json`** (`src/config.ts`, project root, gitignored) — the source of truth for what AWS resources exist for *this* project: bucket, distribution id, OAC ids, per-environment current deploy ids, SSR Lambda/DynamoDB/SQS names, and the AWS account id that owns them. Every command that touches AWS reads/updates this file.
- **`~/.aft/aft.sqlite`** (`src/db.ts`, global, keyed by `AFT_HOME`) — the local "workset": a history of projects and deployments across *all* projects on the machine, used by `aft status`/`aft ui`. Schema migrations are inline (`migrateDeploymentsSchema`) and run on every `getDb()` call.

### Deploy flow (`src/commands/deploy.ts`)
Detect framework (`src/detect.ts`) → decide static vs. `next-ssr` → optionally build (`src/build.ts`) → `ensureBucket`/`syncDirectory` (`src/s3.ts`) → `ensureDistribution` + OAC policy + routing (`src/cloudfront.ts`) → invalidate → record to both `.aft/state.json` and the SQLite workset (`src/db.ts`). Every step that creates an AWS resource calls `checkpointState()` (`src/state-guards.ts`) immediately, so a failed deploy still leaves enough of `.aft/state.json` for `aft destroy` to clean up afterward (`destroyHintAfterPartialDeploy`). SSR deploys are delegated entirely to `src/deploy-ssr.ts` (OpenNext build via `src/opennext.ts` → Lambda via `src/lambda.ts`/`src/iam.ts` → DynamoDB/SQS for ISR → `src/ssr-cloudfront.ts`).

### URL model: production, named environments, and immutable per-deploy URLs
This is the trickiest part of the system and spans `src/environments.ts`, `src/deploy-urls.ts`, and `src/cloudfront.ts`:
- Every static upload lands at an **immutable** S3 prefix `deploys/{depId}/` and stays reachable forever at `https://{cf}/d/{depId}/` via a CloudFront Function that rewrites `/d/{depId}/*` → `/deploys/{depId}/*` (SPA-aware: extensionless paths serve that deploy's `index.html`).
- **`production`** is the default environment: its URL is the distribution root, implemented by pointing the S3 origin's `OriginPath` at the current deploy's prefix.
- **Named environments** (`staging`, `dev`, …) live at `https://{cf}/e/{env}/`, served via a second CloudFront Function that strips the `/e/{env}` prefix so the same `OriginPath`-per-deploy trick works without redeploying.
- `aft rollback` just repoints an environment's `OriginPath` (or the env-alias mapping) at a previous `depId` — no rebuild, no reupload.
- Next.js SSR currently only supports the `production` environment (`assertSsrAllowsEnv` in `src/state-guards.ts`); attempting `--env` on SSR is rejected before any AWS calls.

### Safety guards (`src/state-guards.ts`)
- `assertStateAccount` refuses to destroy/rollback if the current AWS credentials' account id doesn't match the account id recorded in `.aft/state.json` at deploy time — prevents cross-account accidents when switching `--profile`.
- `assertModeCompatible` blocks switching a project between `static` and `ssr` in place (would orphan the other stack) — requires `aft destroy --yes` first.
- `checkpointState` is called after *each* AWS resource creation during deploy so partial failures remain destroyable.

### Destroy flow (`src/commands/destroy.ts`, `src/destroy-project.ts`, `src/destroy-verify.ts`)
Destroy always does a live AWS **before** probe, deletes, then a live **after** probe (`remainingLive`/`formatLiveChecks`) — it only archives the local workset row when the after-probe confirms AWS is actually empty. If resources remain, `.aft/state.json` is deliberately left intact so a retry has something to work from.

### CloudFront preflight (`src/cloudfront-preflight.ts`)
New AWS accounts often can't create CloudFront distributions until AWS Support verifies them. `assertCloudFrontCreateAccess` checks this explicitly, before storage or Lambda resources are created, so failures happen early and cleanly.

### Testing conventions (from CONTRIBUTING.md)
- Tests are colocated as `src/<name>.test.ts` and compiled alongside source (no separate test dir).
- AWS is faked via `src/test-utils/mock-aws.ts`: `createMockAws()` builds a full `AwsClients` stand-in whose `.send()` dispatches on the SDK command's **constructor name** (e.g. `HeadBucketCommand`, `DescribeTableCommand`); `sequenceHandlers()` lets a single mock return different responses on successive calls (useful for before/after destroy-verify polling).
- Tests that touch `~/.aft` must set `AFT_HOME` to a temp dir and call `resetDbCacheForTests()` (`src/db.ts`) after switching it, so the developer's real workset DB is never touched.
- When adding new AWS calls, inject `AwsClients` (or a `.send`-compatible client) rather than constructing SDK clients inline, so the call site stays mockable.

### Env var precedence for deploys (`src/env.ts`)
`.env` < `.env.local` < `.env.production`/`.env.production.local` < `aft.json` `"env"` < shell/CI `process.env`. Static builds get vars injected at build time (`VITE_*`, `NEXT_PUBLIC_*`); SSR additionally passes user vars to the server Lambda.

## Guidelines from CONTRIBUTING.md worth repeating

1. Comment the *why* on non-obvious AWS/CDN choices (OAC, SPA error pages, credential chain) — most existing modules already have a header comment doing this; follow the pattern.
2. Prefer small PRs: one feature or fix. Don't expand into full PaaS (ECS/K8s/managed DBs) without discussion — static/SPA and Next.js SSR are the current scope.
3. Never commit `.aft/state.json`, AWS keys, or real account IDs in examples.
