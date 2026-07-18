# aft — product direction (open source)

## North star

**Better Amplify + Vercel-like experience, on the customer’s AWS.**

Ship as an **open-source CLI** first (Apache-2.0). Trust matters when touching someone’s AWS account.

## Focus (in order)

1. Static HTML
2. React / Vite / Vue SPAs (including Rsbuild → `build/`)
3. Next.js static export
4. Next.js SSR (OpenNext) — Lambda + CloudFront in the user’s AWS account
5. Other apps (APIs, workers) — only after frontend DX is loved

## Open source boundaries

| Open (this repo) | Later / optional commercial |
| --- | --- |
| CLI + deploy engine | Hosted dashboard |
| Framework detection | Team accounts / SSO |
| S3 + CloudFront automation | Managed preview URLs SaaS |

## What we refuse to do early

- Don’t become Porter/Flightcontrol (full K8s/ECS PaaS) on day one
- Don’t build AI DevOps before `aft deploy` is delightful
- Don’t require a new auth system — **AWS CLI credentials only** for the OSS CLI

## Success test

```bash
aft deploy
```

→ CloudFront URL in the user’s AWS account, no AWS Console.
