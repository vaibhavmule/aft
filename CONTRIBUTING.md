# Contributing to aft

Thanks for helping. aft is an **open-source** CLI: Apache-2.0.

## What we're building

Vercel-like DX for deploying frontends into **the user's AWS account**, using their existing AWS CLI credentials.

**Requires Node 22+** (use [nvm](https://github.com/nvm-sh/nvm): `nvm use` with the repo `.nvmrc`).

## Dev setup

```bash
git clone https://github.com/vaibhavmule/aft.git
cd aft
npm install
npm run build
npm link          # optional: aft on your PATH
aft --help
```

Run without building:

```bash
npm run aft -- detect
npm run aft -- deploy --dry-run
```

## Tests

Unit tests use **Node’s built-in test runner** and **mock AWS clients** — no real AWS credentials or network.

```bash
npm test                 # build + run dist/**/*.test.js
npm run test:coverage    # same + c8 text/lcov report
npm run typecheck
```

- Pure logic: environments, detect, resource names, cost, errors, state guards
- AWS seams: `src/test-utils/mock-aws.ts` fakes `.send()` by command name (`HeadBucketCommand`, `DescribeTableCommand`, …)
- Destroy verify / teardown / DynamoDB wait / CF preflight / promote are covered with mocks
- Set `AFT_HOME` to a temp directory in tests so `~/.aft` is never touched (`resetDbCacheForTests()` after switching)

When adding AWS calls, prefer injecting `AwsClients` (or a `.send`-compatible client) so tests can mock them.

## Guidelines

1. **Comment the why** on non-obvious AWS / CDN choices (OAC, SPA error pages, credential chain).
2. Prefer small PRs: one feature or fix.
3. Don't expand into full PaaS (ECS/K8s/DBs) without discussion — frontend static/SPA first.
4. Never commit `.aft/state.json`, AWS keys, or real account IDs in examples.
5. Local workset lives in `~/.aft/aft.sqlite` — do not commit that path.

## License

By contributing, you agree your contributions are licensed under Apache-2.0.

## Local demo (weekend)

```bash
npm run build && npm link
cd examples/hello
aft deploy --skip-build
aft ui
```
