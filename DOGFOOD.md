# Polymerize dogfood notes

Target launch window: **28 July 2026 (Tue, IST morning)** for Show HN / Product Hunt.

## Results (2026-07-19)

| App | Mode | Verified | Notes |
|-----|------|----------|-------|
| **executive** | Next SSR (OpenNext) | CF 200, FURL 403 | Preview destroyed after verify |
| **internal-dash** | Next SSR (OpenNext) | CF 200, FURL 403 | Needed OG `display:flex` + nodejs runtime for icons; destroyed after verify |
| **Frontend-PolymerizeLabs** | Static Rsbuild → `build/` | CF 200 | 186MB upload; destroyed after verify |

All previews used Polymerize AWS account `659416506899` and were torn down with `aft destroy --yes` so nothing is left billing.

## App order used

1. executive → 2. internal-dash → 3. Frontend-PolymerizeLabs

## aft requirements met

- Static SPA on `main`
- Next SSR: **AWS_IAM Function URLs + CloudFront OAC**, IAM scoped to account/region, CloudFront **updated on redeploy**, SSR-aware `aft destroy`
- Smoke fixture: `examples/next-ssr`

## Hygiene

Always `aft destroy --yes` when a Polymerize preview is no longer needed.
