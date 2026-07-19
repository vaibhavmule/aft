# Vite SPA example

Minimal React + Vite app for dogfooding `aft` SPA deploys (`dist/`).

## Setup

```bash
cd examples/vite-spa
npm install
```

## Deploy

```bash
# from aft repo root
npm run build && npm link

cd examples/vite-spa
aft detect
aft deploy --dry-run
aft deploy --profile <aws>    # runs vite build, then uploads dist/
```

## Destroy

```bash
aft destroy --yes
```
