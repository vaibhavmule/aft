# Launch — 28 July 2026 (IST)

## Timing

Post **Tuesday morning IST** (Show HN / PH window). Do not soft-launch over the weekend.

## Draft Show HN

**Title:** Show HN: aft – deploy static (and Next.js) sites to your own AWS like Vercel

**Body:**

aft is an open-source CLI that deploys frontends into **your** AWS account (S3 + CloudFront, Next.js SSR via OpenNext + Lambda).

```bash
aft deploy
→ https://d123.cloudfront.net
aft ui      # local workset
aft destroy # tears down what it created
```

Why: Amplify/Vercel-like DX without giving up the AWS account. Credentials = existing AWS CLI. Inventory stays local (`~/.aft/aft.sqlite`) so destroy is always possible.

Dogfooded against Polymerize apps on 2026-07-19 (executive + internal-dash SSR, main Frontend static) — preview URLs verified then destroyed.

Repo: https://github.com/vaibhavmule/aft

## Product Hunt

**Tagline:** Deploy to your AWS account with Vercel-like DX

**Topics:** Developer Tools, Open Source, AWS

## Checklist (day-of)

- [ ] Hello / SSR example stacks destroyed if not needed
- [ ] README + GIF or asciinema of deploy → URL → `aft ui`
- [ ] Post Show HN first, then PH
- [ ] Monitor GitHub issues for AWS credential / region questions
