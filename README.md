# aft

**Open source.** Better Amplify + Vercel-like DX — deploy static frontends to **your** AWS account.

```bash
aft deploy
→ https://d123.cloudfront.net
  project   proj_…
  deploy    dep_…
aft ui      # local workset dashboard
```

License: **Apache-2.0** · Requires **Node 22+** (local SQLite via `node:sqlite`)

## Why open source?

- You connect **your** AWS account — the deploy engine should be auditable.
- Uses your existing **AWS CLI** credentials (no proprietary login for the CLI).
- Local workset DB on your machine (`~/.aft/aft.sqlite`). Hosted “aft Cloud” comes later.

## Framework support

| Framework | Today | Notes |
| --- | --- | --- |
| Static HTML | ✅ | Just `index.html` |
| React (Vite) | ✅ | Auto build → `dist/` |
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
npm install
npm run build
npm link
```

## Quick start

```bash
cd my-app
aft init
aft deploy          # S3 + CloudFront + workset row
aft status
aft ui              # http://127.0.0.1:8787
```

### Destroy (static resources)

```bash
aft destroy --yes   # deletes CloudFront + S3 bucket; archives project locally
```

## Local workset

Every successful deploy writes to **`~/.aft/aft.sqlite`**:

- `proj_…` project id (stable per folder path)
- `dep_…` deployment id
- estimated monthly cost from upload size (rough, not your AWS bill)

`aft ui` lists projects and deploy history. Localhost only — no cloud account.

## What it creates in your AWS account

**Static / SPA**

- Private **S3** bucket (`aft-<project>-<account-id>`)
- **CloudFront** distribution + Origin Access Control
- SPA fallback (403/404 → `/index.html`), like Firebase rewrites
- Per-project state in `.aft/state.json` (gitignored)

## Cost estimates

After deploy, aft prints something like:

`Est. ~$0.85/mo at ~10 GB transfer (estimate, not your bill)`

These are **local estimates** from site size + assumed low traffic. Real AWS Cost Explorer integration is later.

**Next.js SSR (OpenNext)**

- Same S3 bucket for assets + ISR cache prefix
- **Lambda** functions: server, image optimization, revalidation
- **Lambda Function URLs** as CloudFront origins
- **DynamoDB** table + **SQS** FIFO queue for ISR revalidation
- **CloudFront** routing static assets to S3 and everything else to Lambda

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [PRODUCT.md](./PRODUCT.md).

## License

Apache-2.0 — see [LICENSE](./LICENSE).
