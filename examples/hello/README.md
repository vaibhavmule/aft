# Hello (static)

Minimal static site for dogfooding `aft`.

## Run

```bash
# from aft repo root
npm run build && npm link

cd examples/hello
aft detect
aft deploy --dry-run          # no AWS
aft deploy --profile <aws>    # live
aft ui
aft destroy --yes             # teardown
```

Requires Node 22+ and AWS credentials that can create S3 + CloudFront.
