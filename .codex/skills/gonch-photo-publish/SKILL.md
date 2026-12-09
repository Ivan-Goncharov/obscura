---
name: gonch-photo-publish
description: Import photo folders from Yandex Disk Special into the Gonch Photo Obscura site, update galleries.yaml, and deploy to Cloudflare Pages when the user requests publication. Use for requests to add, sync, prepare, or publish Gonch Photo galleries.
---

Work in `~/Documents/dev/projects/obscura`. The source is `~/Pictures/Lumix/Ready/Yandex.Disk.localized/Special`. Each immediate non-hidden folder with supported images becomes one gallery. For example, `Beograd 26` keeps its title and maps to `/photography/beograd-26/`.

1. From the Obscura root run `node <skill-directory>/scripts/import.mjs --dry-run` to see folders, new gallery entries, and photo changes. For a request to list or preview the import plan, stop at the summary. For a request that names a specific folder, append its exact folder name as a quoted argument in both import commands.
2. For import or publication, run the command without `--dry-run`, then `npm run build`. The importer keeps existing gallery settings and YAML sidecars, copies new or updated photos, and leaves originals in Yandex Disk. Deletions in Special do not remove photos from the site. If the source is unavailable or folders collide, resolve or report that before deployment. Check generated gallery pages under `dist/photography/`.
3. An explicit request to publish or deploy authorizes uploading the resulting site. For local preparation, finish after the build. For publication, use the existing `gonch-photo` Direct Upload project and its production branch `main`. Verify the target and authenticate Wrangler if needed. From the Obscura root use `npx wrangler pages deploy dist --project-name=gonch-photo --branch=main`. Upload only `dist/`, then verify the production deployment and the affected gallery URLs at `https://gonch-photo.pages.dev`. If authorization or deployment fails, report the blocker and the local build result separately.

The deploy ships the complete site currently built in Obscura, including any sample content that is still configured. See [Cloudflare Pages Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/).
