# aft

**Open source.** Better Amplify + Vercel-like DX — deploy frontends to **your** AWS account.

```bash
aft deploy
→ https://d123.cloudfront.net
```

License: **Apache-2.0**

## Why open source?

- You connect **your** AWS account — the deploy engine should be auditable.
- Uses your existing **AWS CLI** credentials (no proprietary login required for the CLI).
- Start simple: static HTML, React, Vite, Next static export — grow in the open.

Hosted extras (dashboard, team features, preview SaaS) can come later. The CLI stays open.

## Product promise

| | Amplify | Vercel | **aft** |
| --- | --- | --- | --- |
| Your AWS | ✅ | ❌ | ✅ |
| Great DX | ❌ | ✅ | ✅ (goal) |
| Open source CLI | ❌ | ❌ | ✅ |

## Framework support

| Framework | Today | Notes |
| --- | --- | --- |
| Static HTML | ✅ | Just `index.html` |
| React (Vite) | ✅ | Auto build → `dist/` |
| React (CRA / Rsbuild) | ✅ | → `build/` (e.g. Polymerize) |
| Vue / Vite | ✅ | → `dist/` |
| Next.js static export | ✅ | `output: 'export'` → `out/` |
| Next.js SSR | ✅ | OpenNext → Lambda + CloudFront |
| APIs / servers | 🔜 | Later |

```bash
aft detect   # what aft thinks your project is
aft init     # write aft.json
aft deploy   # build + S3 + CloudFront
aft status
```

## Auth = AWS CLI

```bash
aws sts get-caller-identity   # must work first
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
aft deploy
```

## What it creates in your AWS account

**Static / SPA**

- Private **S3** bucket (`aft-<project>-<account-id>`)
- **CloudFront** distribution + Origin Access Control
- SPA fallback (403/404 → `/index.html`), like Firebase rewrites
- Local state in `.aft/state.json` (gitignored)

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
