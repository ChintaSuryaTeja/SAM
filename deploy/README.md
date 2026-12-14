# SAM staging

## Local development

Install Node 24, Python 3.13, uv, and PostgreSQL 18. Run `npm ci` and `uv sync --locked`. Create separate local PostgreSQL databases for development and verification. Give the verification database a name ending in `_test` so the test harness can safely create and remove its own isolated schemas.

Set `SAM_DATABASE_URL` to the development database using the SQLAlchemy `postgresql+psycopg://` scheme. With local HTTP the app defaults to `http://127.0.0.1:5173` for Vite. Supply the exact browser origin through `SAM_ORIGIN` when serving the built frontend from FastAPI directly.

```sh
uv run --locked alembic upgrade head
uv run --locked python -m sam_api.manage add-member founder@example.test 'Sample Founder' '#78A48F'
uv run --locked python -m sam_api.manage seed-samples founder@example.test
```

The account command prompts for the password and confirmation. It accepts 15 to 256 characters. Start `npm run dev:api` and `npm run dev` in separate terminals. Open `http://127.0.0.1:5173` to sign in and see the project dashboard. With R2 unconfigured, uploaded PDFs go to `.sam-local/uploads` by default. Set `SAM_UPLOAD_DIR` to use another writable directory. The **Canvas prototype** link opens the original sample workspace. Its drafts live in that browser under the signed-in member ID. Old drafts from the unsigned prototype have no recorded owner and require explicit assignment for import.

Set `SAM_TEST_DATABASE_URL` to the verification database. Install Chromium with `npx playwright install --only-shell chromium`, then run `npm run verify`. Playwright builds and serves the production bundle using a disposable PostgreSQL schema and three synthetic members.

## First deploy

1. Prepare an authorized ARM VM with Docker Engine and Compose, a DNS-only record pointing the staging hostname at the VM, and ingress for TCP 80 and 443. Keep SSH limited to operators. Keep PostgreSQL and FastAPI on the private Compose network. Caddy terminates TLS and receives client connections directly.
2. Create separate private R2 Standard buckets for staging files and database backups. Keep public access disabled. Create separate object read/write credentials scoped to each bucket. Set a 30-day backup lifecycle after verifying the restore drill.
3. Check out the approved release at `/opt/sam`. Copy `deploy/staging.env.example` to `.env`, and copy `deploy/r2.env.example` to `deploy/files.env` and `deploy/backup.env`. Restrict the three files to the deploy operator and enter the values on the VM. Use a random hexadecimal database password and tag the application image with the release revision. Enter the bucket-specific credentials in their respective files.
4. Build, migrate, and start the service.

```sh
docker compose config --quiet
docker compose build api
docker compose up -d --wait db
docker compose run --rm --no-deps api alembic upgrade head
docker compose up -d api caddy
```

5. Run `docker compose exec api python -m sam_api.manage add-member EMAIL 'Display Name' '#RRGGBB'` for each founder using the approved credential delivery channel. Run `docker compose exec api python -m sam_api.manage seed-samples EMAIL` once with a founder's email. This uploads the sample PDF and test image to R2 and records their references and attribution. Use `reset-password EMAIL`, `deactivate EMAIL`, or `activate EMAIL` with the same management command as needed. Each of these operations revokes that account’s existing sessions.
6. Open the HTTPS staging hostname in three separate browser contexts and confirm each founder’s profile. Create a project with a test reference PDF of up to 50 MiB. Verify the four default tabs, that another founder can find and open the project and PDF, and that archiving removes the project from the active list. From a signed-out browser, verify `/` and the project URL redirect to `/sign-in` and the uploaded PDF, sample PDF, and test image URLs return `401`. Confirm the sample PDF renders in the canvas prototype, that an authenticated PDF byte-range request returns `206`, and that Caddy returns `404` for `/internal/health`.

The API needs permission to write and delete file objects in the private files bucket. It tries to remove abandoned uploads immediately and periodically retries cleanup from PostgreSQL records after storage or process failures.

Verify that the PDF pane searches and renders selectable text, and still renders an image-only scan. Drag selected text onto an active canvas, wait for the save, then reload and open the citation. Copy the quote to a different tab and to a project with a different reference PDF. In another founder's session, open the copied citation with the PDF pane collapsed and confirm it loads the original PDF and page through Caddy. Return to the destination project's PDF using **Back to project PDF**. Confirm the original file route requires sign-in.

Upload, paste, and drop a canvas image through Caddy. Verify that each arrives as WebP through the authenticated file route, that a signed-out request returns `401`, and that a copied image still opens after its original canvas copy is deleted. Verify an editable checklist and lead list in two founder sessions. Keep stored image objects available for canvas copies, browser drafts, and backups that reference them.

The founder pilot uses one API worker. Caddy upgrades the authenticated live canvas endpoints to WebSockets. Cursor positions and in-progress previews are held by that worker. PostgreSQL stores committed scenes and attribution. Verify three named cursors and live changes on the same tab through the staging hostname. Disconnect and reconnect one founder and confirm the shared scene catches up. Verify simultaneous edits to different elements save independently and a competing edit to the same element leaves a recoverable browser draft.

## Nightly backup

Run `docker compose run --rm -T backup` and save the object key and SHA-256 printed at the end. The job makes a PostgreSQL custom-format dump, omits live sessions, login counters, and pending upload cleanup records, and verifies the uploaded size and checksum metadata. A restore can share the live files bucket without inheriting deletion work for uploads that may have completed since the backup.

On a systemd host, install `deploy/sam-backup.service` and `deploy/sam-backup.timer` in `/etc/systemd/system/` and run `systemctl daemon-reload` and `systemctl enable --now sam-backup.timer`. The timer uses `/opt/sam` and runs at 20:30 UTC. Verify a timer-triggered run with `systemctl list-timers sam-backup.timer`, `journalctl -u sam-backup.service`, and the matching private R2 object. Backups contain account and application records. Keep downloaded archives in operator-only storage.

## Restore drill

Run the drill from the Linux staging host. Use a fresh database name for each run and the object key printed by the scheduled backup. `fetch` checks the archive hash before writing bytes to stdout.

```sh
set -eu
umask 077
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
docker compose run --rm -T backup python -m sam_api.backup fetch 'database/OBJECT-KEY.dump' > "$archive"
docker compose exec -T db createdb -U sam sam_restore_drill
docker compose exec -T db pg_restore -U sam -d sam_restore_drill \
  --no-owner --no-acl --exit-on-error --single-transaction < "$archive"
docker compose run --rm --no-deps -e SAM_ORIGIN=http://127.0.0.1:8101 \
  -p 127.0.0.1:8101:8000 api sh -ec '
    export SAM_DATABASE_URL="${SAM_DATABASE_URL%/*}/sam_restore_drill"
    python -m sam_api.manage clear-restored-sessions
    exec python -m uvicorn sam_api.main:create_app --factory --host 0.0.0.0 --port 8000
  '
```

Use the host browser or an SSH localhost port forward to open `http://127.0.0.1:8101`. Verify a founder can sign in with the restored profile, open a project and its PDF, and see its four tabs and last editor. Check that the sample PDF and image can also be opened. Record the backup key, checksum, result, and time taken. Stop the temporary app when finished. Keep file objects available for the lifetime of the backups that reference them. This dump contains the file references, and R2 holds the actual file bytes.

Confirm the restored project also shows its saved canvas elements and their creator and editor attribution. Check that typed list rows are editable and canvas images load from the stored file references.
Open a restored quote copied across projects and confirm its citation still reaches the original PDF page.

## Release and rollback

Create a fresh backup, retain the current image tag, and run migrations with the new image before replacing the API container. If the previous release is compatible with the resulting schema, set `SAM_APP_IMAGE` back to that tag and run `docker compose up -d --no-build --no-deps api`. For a schema-incompatible rollback, restore the pre-release backup into a separate database, verify it, then point the previous API image at that verified database during a maintenance window. Retain the original data volume until verification is complete. Milestone 0 is an unsigned prototype and has no public rollback deployment.
