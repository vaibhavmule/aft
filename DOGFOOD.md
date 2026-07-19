# Polymerize dogfood notes

Target launch window: **28 July 2026 (Tue, IST morning)** for Show HN / Product Hunt.

## App order

1. **executive** (Next SSR) — preview URL only
2. **internal-dash** (Next SSR + Mongo + next-auth) — preview URL only
3. **Frontend-PolymerizeLabs** (Rsbuild static → `build/`) — static `aft deploy`

## aft requirements

- Static SPA: already on `main`
- Next SSR: OpenNext path with **AWS_IAM Function URLs + CloudFront OAC**, IAM scoped to account/region, CloudFront **updated on redeploy**, SSR-aware `aft destroy`

## Hygiene

Always `aft destroy --yes` when a Polymerize preview is no longer needed so the shared AWS account is not left billing.
