# Next.js SSR example

Deploys with OpenNext → S3 + Lambda + CloudFront.

## Setup

```bash
cd examples/next-ssr
npm install
```

## Deploy

```bash
# from aft repo root first
npm run build && npm link

cd examples/next-ssr
aft detect
aft deploy --dry-run
aft deploy --profile <aws>
```

aft runs the OpenNext build unless you pass `--skip-build` (requires an existing `.open-next/`).

## Destroy

```bash
aft destroy --yes
```

Tears down CloudFront, S3, Lambdas, DynamoDB, SQS, and the IAM role; archives the project in `aft ui`.
