# Hello World — static HTML

Minimal site for the first `aft` experience. **No framework, no build.**

## 60-second path (no AWS)

From the **aft repo root**:

```bash
nvm use
npm install && npm run build && npm link
npm run demo
```

Or manually:

```bash
cd examples/hello
aft detect
aft deploy --dry-run
```

You should see: framework **Static HTML**, a plan listing S3 + CloudFront + Functions, and `Dry run — no AWS calls`.

## Live deploy (when CloudFront is unlocked)

```bash
cd examples/hello
aws sts get-caller-identity --profile aft
aft deploy --profile aft
aft ui
aft destroy --yes    # teardown when done
```

Expected URLs after a successful deploy:

- Production: `https://{distribution}.cloudfront.net/`
- This deploy: `https://{distribution}.cloudfront.net/d/{depId}/`

## What’s in this folder

| File | Role |
| --- | --- |
| `index.html` | The site |
| `aft.json` | Project name + region (`us-east-1`) |

Requires Node 22+ and (for live deploy) AWS credentials that can create S3 + CloudFront.
