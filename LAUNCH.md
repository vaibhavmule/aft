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
  https://d123.cloudfront.net/d/dep_…/
aft deploy --env staging
aft ui      # local workset
aft destroy # tears down what it created
```

Why: Amplify/Vercel-like DX without giving up the AWS account. Credentials = existing AWS CLI. Inventory stays local (`~/.aft/aft.sqlite`) so destroy is always possible.

Requires Node 22+ (nvm-friendly). Dogfooded against real apps; preview stacks destroyed after verify.

Repo: https://github.com/vaibhavmule/aft

## Product Hunt

**Tagline:** Deploy to your AWS account with Vercel-like DX

**Topics:** Developer Tools, Open Source, AWS

**Gallery (prep):**
- Terminal: `aft deploy` with Deployment Summary / Live URL note
- Screenshot: `aft ui` project detail (inventory + destroy)
- Optional: before/after vs “click through AWS Console”

## Checklist (day-of)

- [ ] Hello / SSR / Vite example stacks destroyed if not needed
- [x] README Architecture + Roadmap + Hello World + dry-run SVG
- [ ] Live GIF/asciinema of `aft deploy` (after CF unlock); UI PNGs via `npm run demo:ui`
- [x] CloudFront unlocked on launch AWS account; smoke `aft deploy --profile aft` (full deploy → staging → rollback → destroy cycle verified live)
- [ ] Post Show HN first, then PH
- [ ] Monitor GitHub issues for AWS credential / region / CF-verify questions

## Demo recording script

```bash
nvm use
cd /path/to/aft && npm run build && npm link
npm run demo                    # no AWS — detect + dry-run
# Seed UI for screenshots:
AFT_HOME=/tmp/aft-demo-ui npm run demo:ui
AFT_HOME=/tmp/aft-demo-ui npm run aft -- ui --port 8787 --no-open

cd examples/hello
# aft deploy --profile aft   # only after Support unlocks CloudFront
```

Asciinema: `asciinema rec aft-demo.cast` then convert to GIF for README.

## Reply snippets

**Credentials:** aft uses your AWS CLI login (`~/.aws` / `--profile`). No separate aft account.

**CloudFront blocked:** New accounts need Account Verification in AWS Support — paste:  
`Account Verification before I can add new CloudFront resources, currently it is blocked to create`

**vs Amplify / Vercel:** Same DX idea; resources stay in **your** AWS; OSS + local workset.
