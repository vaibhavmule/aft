# sites/

The **aft.page** website lives in the sibling repo:

`../aft.page/www` (on disk: next to this `aft` checkout)

Deploy that folder with the OSS CLI if you want to dogfood:

```bash
# from aft repo root after npm run build:
cd ../aft.page/www
node ../../aft/dist/bin.js deploy --provider cloudflare --domain aft.page
# or AWS:
node ../../aft/dist/bin.js deploy --provider aws --profile aft
```
