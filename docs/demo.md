# Demo recording notes

Capture for README / Show HN / Product Hunt. Prefer assets under `docs/assets/`.

## No-AWS path (do this anytime)

```bash
nvm use
npm run build && npm link
npm run demo
# = aft detect + aft deploy --dry-run in examples/hello
```

Terminal mock already in README: [`docs/assets/aft-hello-dry-run.svg`](./assets/aft-hello-dry-run.svg).

### Seeded UI screenshots

```bash
AFT_HOME=/tmp/aft-demo-ui node --import tsx scripts/seed-demo-workset.ts
AFT_HOME=/tmp/aft-demo-ui npm run aft -- ui --port 8787 --no-open
```

Open http://127.0.0.1:8787 — capture:

1. Project list (`aft-hello` row)
2. Project detail (inventory + deploy history)

Save as `docs/assets/aft-ui-list.png` and `docs/assets/aft-ui-detail.png`.

## Live path (when CloudFront unlocked)

```bash
cd examples/hello
aft deploy --profile aft
aft ui
```

## Assets checklist

| Asset | Status |
| --- | --- |
| Terminal dry-run SVG | ✅ `docs/assets/aft-hello-dry-run.svg` |
| `aft ui` list screenshot | ✅ `docs/assets/aft-ui-list.png` (seeded) |
| `aft ui` detail screenshot | ✅ `docs/assets/aft-ui-detail.png` (seeded) |
| Live `aft deploy` asciinema/GIF | blocked on AWS Support |

Asciinema (optional): `asciinema rec aft-demo.cast` then convert to GIF for README.
