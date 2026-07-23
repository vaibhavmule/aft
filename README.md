# aft

**Open source.** Better Amplify + Vercel-like DX — deploy static frontends to **your** AWS account.

```bash
aft deploy
→ https://d123.cloudfront.net          # production (current)
  https://d123.cloudfront.net/d/dep_…/ # immutable (this deploy)
aft deploy --env staging
→ https://d123.cloudfront.net/e/staging/
aft rollback dep_… --env production
aft ui
```

License: **Apache-2.0** · Requires **Node 22+** ([nvm](https://github.com/nvm-sh/nvm): `nvm use` — see `.nvmrc`)

## Why open source?

- You connect **your** AWS account — the deploy engine should be auditable.
- Uses your existing **AWS CLI** credentials (no proprietary login for the CLI).
- Local workset DB on your machine (`~/.aft/aft.sqlite`). Hosted “aft Cloud” comes later.

## Framework support

| Framework | Today | Notes |
| --- | --- | --- |
| Static HTML | ✅ | Just `index.html` |
| React (Vite) | ✅ | Auto build → `dist/` — see `examples/vite-spa` |
| React (CRA / Rsbuild) | ✅ | → `build/` |
| Vue / Vite | ✅ | → `dist/` |
| Next.js static export | ✅ | `output: 'export'` → `out/` |
| Next.js SSR | ✅ | OpenNext → Lambda + CloudFront (IAM Function URLs) |
| APIs / servers | 🔜 | Later |

## Auth = AWS CLI

```bash
aws sts get-caller-identity
aft deploy
aft deploy --profile work
```

## Install (from source)

```bash
git clone https://github.com/vaibhavmule/aft.git
cd aft
nvm use                 # Node 22+
npm install
npm run build
npm link                # puts `aft` on your PATH
```

npm publish / package name TBD.

## Quick start

```bash
cd my-app
aft init
aft deploy --dry-run    # plan only — no AWS
aft deploy              # production → https://{cf}/ + unique /d/{depId}/
aft deploy --env staging
aft rollback            # list versioned deploys
aft rollback dep_… --env production
aft status
aft ui                  # http://127.0.0.1:8787
```

### Unique URLs, environments, rollback (static / SPA)

Each deploy uploads to an immutable S3 prefix and stays reachable at:

`https://{cloudfront}/d/{depId}/`

Named environments point at a current deploy (no rebuild on rollback):

| Environment | URL |
| --- | --- |
| `production` (default) | `https://{cloudfront}/` |
| `staging`, `dev`, … | `https://{cloudfront}/e/{env}/` |

```bash
aft deploy --env staging
aft rollback dep_a1b2c3 --env staging
```

Or **aft ui** → deploy history → **Preview** / **Make live**.

Next.js SSR: production URL only for now (Lambda versioning later).

### Environment variables

aft loads env the same way Vercel-ish builds do — **no Secrets Manager for v1**.

| Source | Typical use |
| --- | --- |
| `.env` | Shared non-secrets (can commit) |
| `.env.local` | Secrets (gitignored) |
| `.env.production` / `.env.production.local` | Production overrides |
| `aft.json` → `"env": { … }` | Public defaults |
| Shell / CI `process.env` | Highest precedence |

- **Static / SPA:** vars are injected into the build process (`VITE_*`, `NEXT_PUBLIC_*`, etc.).
- **Next.js SSR:** same for OpenNext build, plus user vars on the **server Lambda**.
- Values are never logged.

### Destroy

```bash
aft destroy          # live AWS inventory (BEFORE) — nothing deleted yet
aft destroy --yes    # delete PRESENT resources, then re-check (AFTER must be empty)
```

Destroy only archives the local workset row when the **after** probe finds nothing left in AWS (S3, CloudFront, OACs, functions, SSR stack). If something remains, state is kept so you can retry.

Or open **aft ui** → project → **Destroy**: live PRESENT list → type project name → destroy + verify.

## Examples

| Path | Kind |
| --- | --- |
| [`examples/hello`](./examples/hello) | Static HTML |
| [`examples/vite-spa`](./examples/vite-spa) | React + Vite SPA |
| [`examples/next-ssr`](./examples/next-ssr) | Next.js SSR (OpenNext) |

## Local workset

Every successful deploy writes to **`~/.aft/aft.sqlite`**:

- `proj_…` project id (stable per folder path)
- `dep_…` deployment id + Deployment Summary
- estimated monthly cost (rough, not your AWS bill)

`aft ui` lists projects and deploy history. Localhost only.

## What it creates in your AWS account

**Static / SPA**

- Private **S3** bucket (`aft-<project>-<account-id>`)
- **CloudFront** distribution + Origin Access Control
- SPA fallback (403/404 → `/index.html`)
- Per-project state in `.aft/state.json` (gitignored)

**Next.js SSR (OpenNext)**

- Same S3 bucket for assets + ISR cache
- **Lambda** (server, image, revalidate) with IAM Function URLs
- **DynamoDB** + **SQS** for ISR
- **CloudFront** routing static → S3, rest → Lambda

## Troubleshooting

### CloudFront: “account must be verified”

New AWS accounts often cannot create CloudFront until Support verifies them. aft checks this **before** creating storage.

1. Open [AWS Support](https://console.aws.amazon.com/support/home#/)
2. Case type **Account** → category **Account Verification**
3. Subject / description:

   `Account Verification before I can add new CloudFront resources, currently it is blocked to create`

4. When the case is resolved, run `aft deploy` again.

### Node version

aft needs **Node 22+** (`node:sqlite`). With nvm:

```bash
nvm install   # reads .nvmrc
nvm use
node -v       # should be v22+ or v24+
```

### AWS profile

```bash
aws sts get-caller-identity --profile my-profile
aft deploy --profile my-profile
```

## Demo (terminal)

```bash
cd examples/hello
aft detect
aft deploy --dry-run
# aft deploy --profile <aws>   # when CloudFront is unlocked
aft ui --no-open
```

Record a GIF/asciinema for README later — see [LAUNCH.md](./LAUNCH.md).

## Tests

```bash
npm test              # no AWS credentials required — mocks cover destroy/verify/promote
npm run test:coverage # c8 text + lcov (see coverage/)
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for how mock AWS clients and `AFT_HOME` work.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

Apache-2.0 — see [LICENSE](./LICENSE).
