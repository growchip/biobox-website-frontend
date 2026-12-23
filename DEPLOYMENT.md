# CI and production deployment

The workflow in `.github/workflows/ci-cd.yml` runs `npm ci`, lint, a production
build, and a TypeScript check on pull requests and main-branch runs. A successful
push to `main` or manual run on `main` can deploy a built release. The production
layout must be prepared and the rollback procedure tested before enabling it.

## GitHub configuration

Create a GitHub environment named `production`, restrict deployment branches to
`main`, and enable required reviewer approval. Configure these environment
variables there. The three build variables must also exist at **repository**
level for pull requests, which do not have access to the production environment.
Environment values override repository values for main builds. The CI and
deploy jobs both reference `production`, so each may require approval.

| Variable | Value or source |
| --- | --- |
| `PROD_SSH_HOST` | `62.72.29.98` |
| `PROD_SSH_USER` | `root` currently; replace with a restricted deploy user after provisioning and testing one. |
| `PROD_SERVER_API_URL` | Exact value of `NEXT_PUBLIC_API_URL` in the existing Biobox `.env`. |
| `PROD_SERVER_IMAGE_URL` | Exact value of `NEXT_PUBLIC_IMAGE_URL` in the existing Biobox `.env`. |
| `PROD_SERVER_IMAGE_PATH` | Exact value of `NEXT_PUBLIC_IMAGE_PATH` in the existing Biobox `.env`. |
| `PROD_SITE_URL` | `https://www.bioboxpharma.com` (documentary; the current application does not read it). |
| `PROD_FRONTEND_HEALTH_URL` | `https://www.bioboxpharma.com/`. |

Inspect the existing `.env` privately on the server to copy the three values;
do not post or log the file. They are `NEXT_PUBLIC_*` values and are embedded
in the browser bundle, so they must not contain credentials. The image hostname
currently resolves to `bioboxpharma.com` and the configured image path starts
with `/storage`; `next.config.ts` allows this host and the previous host.

Configure these production environment secrets:

| Secret | Purpose |
| --- | --- |
| `PROD_SSH_PASSWORD` | SSH password, supplied via a temporary `SSH_ASKPASS` helper; never a command-line argument. |
| `PROD_SSH_KNOWN_HOSTS` | Out-of-band verified host-key line(s) for `62.72.29.98`. |
| `PROD_API_KEY` | Not used by this Biobox version; configuring it does not secure or replace the existing client-side API-key header. |

Unlike Rechelist, Biobox currently uses `NEXT_PUBLIC_API_URL`,
`NEXT_PUBLIC_IMAGE_URL`, and `NEXT_PUBLIC_IMAGE_PATH`. Its API key header is
hard-coded in client-side source and can be exposed to visitors. Do not copy it
into a `NEXT_PUBLIC_*` variable or assume `PROD_API_KEY` protects it; move API
access behind a server-side boundary and rotate the key as a separate,
coordinated application/backend change. A PR has no production secrets and the
current build does not use a secret or placeholder API key.

## First-time server preparation

This is a live service. Obtain explicit approval before **each** server change,
including the backup, migration, test release, PM2 reload and rollback test.
The existing application is a plain checkout at `/var/www/frontend/biobox`,
managed by root's PM2 process `BIOBOX - Next` (`npm run start`, port 3000).
Nginx proxies the site to that port. Do not edit Nginx or touch Rechelist.

1. Arrange a maintenance/rollback plan. Moving a live directory and reloading a
   fork-mode process can interrupt requests; these steps alone cannot guarantee
   zero downtime. Verify local and public HTTP 200 before and after each change.
2. Back up the existing checkout, including its `.env` and `.git` but excluding
   `node_modules` and `.next`, to a uniquely named archive under `/root` outside
   the web root; set mode `600` and verify the archive. Back up any other needed
   data separately. The archive contains secrets and must remain private.
3. Create `/var/www/frontend/biobox-releases` and
   `/var/www/frontend/biobox-shared`. Privately copy the existing `.env` to
   `biobox-shared/.env` with mode `600`, verify the copy matches, then atomically
   replace the original with an absolute symlink to the shared file. Verify
   `test -e` follows the link.
4. Preserve the existing checkout as `biobox-releases/initial`, make
   `biobox-releases/current` point to it, and make `/var/www/frontend/biobox`
   point to `current`. A Linux `renameat2(RENAME_EXCHANGE)` between the checkout
   directory and a prepared symlink can avoid a missing-path gap; plan and
   validate the exchange and its reversal before using it. Check the symlinks,
   the initial release's `.env`, local port 3000 and the public site. Record the
   PM2 PID and `/proc/<pid>/cwd`; reload only `BIOBOX - Next` with `--update-env`,
   then verify a changed PID and the expected release cwd.
5. Test a release and a deliberately failed health check with explicit approval.
   Confirm the old `current` target and working site are restored. An initial
   migration rollback must restore the original checkout and `.env` paths,
   reload only the Biobox process, and verify both health checks. Keep the
   backup and original release until recovery has been confirmed.
6. Replace root SSH with a restricted deploy user when feasible. Arrange access
   to only the Biobox paths and the intended PM2 process; root SSH grants broad
   control of this shared server, including Rechelist.

The ecosystem file pins the existing process name, working directory and start
command. Node.js 20.9 or later, npm and PM2 must be available in a non-interactive
login shell. Next's TypeScript config requires `typescript` at runtime, so the
server install must include development dependencies.

## Behavior and rollback

The workflow transfers `.next` without its cache, `public`, package files,
`next.config.ts`, and the ecosystem file, but not `node_modules` or `.env`.
To reduce traffic on the slow link, rsync compares checksums and copies matching
files from the current release on the server (`--copy-dest`), without hardlinks.
New or changed assets still travel over the link and must fit the ten-minute
transfer limit. It does not carry files that are absent from the new artifact.
Each unique `<sha>-<run_id>-<run_attempt>` release receives
`npm ci --include=dev --no-audit --no-fund`
on the server and an absolute symlink to the shared `.env`. `current` is
switched using a temporary symlink and `mv -Tf`. Only `BIOBOX - Next` is
reloaded; Nginx and the backend are unchanged. Releases are not automatically
pruned and `rsync --delete` is not used. Rerunning the workflow creates a new
release directory for each attempt, even without a new commit. If only the
deploy job is rerun, it downloads the artifact produced by its successful CI
job; that artifact must still be retained (two days).

The public HTTPS root must return HTTP 200 after redirects. A failed switch,
reload, or health check attempts to restore the previous release and reload the
process, and leaves the job failed. Cancellation or a lost runner can prevent
automatic rollback; inspect the server and recover manually. Health checks do
not prove every page or backend feature works. The current PM2 process runs in
fork mode: reload tests observed a brief connection refusal and HTTP 502 before
recovery. The workflow does not provide zero-downtime deployments.

For manual rollback, first verify the desired previous release exists, its
`.env` resolves, and its application is compatible with the shared environment.
With approval, replace the example path below and run:

```bash
set -euo pipefail
root=/var/www/frontend/biobox-releases
previous="$root/REPLACE_WITH_PREVIOUS_RELEASE"
tmp="$root/.rollback-manual-$(date -u +%Y%m%dT%H%M%SZ)"
test -d "$previous" && test -e "$previous/.env"
ln -s "$previous" "$tmp"
mv -Tf "$tmp" "$root/current"
pm2 reload "BIOBOX - Next" --update-env
pm2 save
```

Verify
`http://127.0.0.1:3000/`, `https://www.bioboxpharma.com/`, the process PID/cwd
and application logs. Do not use `pm2 startOrReload ... --only`: it did not
reliably reload the sibling app on this PM2 version.

## Local and production commands

- Local validation: `npm ci`, `npm run lint`, `npx tsc --noEmit`, and
  `npm run build`. Configure the three `NEXT_PUBLIC_*` variables above for a
  production-equivalent build. They are compiled into the bundle.
- Production runtime: `npm run start`, managed by PM2 on port 3000. No automatic
  database migration, server-side build, or release pruning is performed.
- There is no frontend test script in `package.json`.
