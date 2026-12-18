# syntax=docker/dockerfile:1.7
#
# Compass Tools - production image for the self-hosted (OVHcloud VPS + Docker Compose + Cloudflare Tunnel) deployment.
# See docs/DEPLOYMENT_OVHCLOUD_CLOUDFLARE.md. NOT used by the Cloudflare Workers build.
#
# Stages
#   deps     reproducible dependency install from package-lock.json (+ `prisma generate` via the project's postinstall)
#   builder  `next build` (standalone output)
#   tools    builder + full dependencies: Prisma CLI migrations and operational scripts (tsx). Run on demand, never long-lived.
#   runner   the production server: only the traced standalone output, non-root. THIS is the default (last) target.
#
# Build:   docker compose build app            (or: docker build --build-arg APP_BASE_URL=https://compass-tools.com -t compass-tools .)
#
# SECRETS: none are needed, accepted or baked in. The only build arguments are APP_BASE_URL (a PUBLIC origin) and the two optional, equally public quote-page settings ASSET_PREFIX and PUBLIC_QUOTE_BASE_URL. Every secret
# (DATABASE_URL, CARD_ENCRYPTION_KEY, GOOGLE_CLIENT_SECRET, ...) reaches the container at RUN time from the protected .env file via
# compose.yaml. The build context must not contain .env or key files: see .dockerignore.

# Pinned by version AND digest (the multi-arch index digest, verified against Docker Hub on 2026-10-13). A floating tag such as
# `node:24` could change under a rebuild; the digest cannot. Update policy: docs/DEPLOYMENT_OVHCLOUD_CLOUDFLARE.md (Updating base images).
# Debian bookworm: the project's native modules (sharp/libvips, the Prisma schema engine) ship glibc builds for it.
ARG NODE_IMAGE=node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20

FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# openssl: required by the Prisma schema engine (prisma migrate). ca-certificates: TLS to Google and Gmail.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# ---- deps -------------------------------------------------------------------------------------------------------------------
FROM base AS deps
# Only what `npm ci` and the postinstall `prisma generate` need, so this layer is cached until the lockfile or schema changes.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci

# ---- builder ----------------------------------------------------------------------------------------------------------------
FROM deps AS builder
COPY . .
# The statically generated public pages (canonical URLs, sitemap, Open Graph) bake the site's origin in AT BUILD TIME, and the
# Gmail OAuth redirect URI is derived from the same value at run time. Changing the domain therefore needs a rebuild.
ARG APP_BASE_URL
# Optional, PUBLIC and empty by default: only for quote pages served under the company website's host (docs/PUBLIC_QUOTE_URL.md).
ARG ASSET_PREFIX=
ARG PUBLIC_QUOTE_BASE_URL=
ENV NEXT_OUTPUT=standalone \
    APP_BASE_URL=${APP_BASE_URL} \
    ASSET_PREFIX=${ASSET_PREFIX} \
    PUBLIC_QUOTE_BASE_URL=${PUBLIC_QUOTE_BASE_URL} \
    NODE_OPTIONS=--max-old-space-size=3072
RUN case "${APP_BASE_URL}" in \
      https://*) ;; \
      *) echo "ERROR: build argument APP_BASE_URL must be the public https origin, e.g. https://compass-tools.com" >&2; exit 1 ;; \
    esac \
 && npx prisma generate \
 && npm run build \
 && test -f .next/standalone/server.js

# ---- tools ------------------------------------------------------------------------------------------------------------------
FROM builder AS tools
ENV NODE_ENV=production
# The IP-geolocation database directory, owned by `node`, so a NEW named volume mounted here (compose: geoip_data) is initialised writable by the
# unprivileged user that runs `geoip-update`. Public data only; docs/GEOIP.md section 2b.
RUN mkdir -p /var/lib/compass-tools/geoip && chown node:node /var/lib/compass-tools/geoip
USER node
# Default is read-only: it only reports migration status. Applying migrations is always an explicit, separate command.
CMD ["npx", "prisma", "migrate", "status"]

# ---- runner -----------------------------------------------------------------------------------------------------------------
FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NODE_OPTIONS=--max-old-space-size=1024 \
    UPLOAD_STORAGE_DIR=/var/lib/compass-tools/uploads
# The traced standalone server (its own minimal node_modules), then the static assets it does not copy itself.
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
# `sharp` (company-logo processing) is a native addon. Next's file tracer copies its .node file but not always the libvips
# libraries beside it, so take the COMPLETE platform packages from the dependency install. (The app also loads sharp lazily, so a
# problem here could only ever affect logo processing, never server start-up.)
COPY --from=deps --chown=node:node /app/node_modules/@img ./node_modules/@img
# Small, dependency-free helpers: container health probe and the daily CVV-cleanup scheduler.
# website-signing-preflight.mjs: deploy/deploy.sh runs it in this image to refuse an unsafe signing configuration before anything is started.
COPY --from=builder --chown=node:node /app/scripts/healthcheck.mjs /app/scripts/cvv-cleanup-scheduler.mjs /app/scripts/website-signing-preflight.mjs ./scripts/
# Lead documents (uploads) live OUTSIDE the image and OUTSIDE the container's writable layer: compose.yaml bind-mounts a host directory
# over this path. The directory is created here (owned by the unprivileged `node` user, uid/gid 1000, mode 0700) only so the mount point
# exists and has the right owner if someone runs the image by hand - without the bind mount the application treats the store as
# unavailable in production rather than silently keeping customer files in a layer that disappears with the container.
RUN mkdir -p /var/lib/compass-tools/uploads \
 && chown node:node /var/lib/compass-tools/uploads \
 && chmod 0700 /var/lib/compass-tools/uploads
# PostgreSQL 17 client tools (pg_dump, pg_restore) for the Admin "Database Backup" page. The database server is postgres:17.x (compose.yaml) and pg_dump refuses to dump a NEWER
# server, so the client must be 17 as well; Debian bookworm itself ships 15, so it comes from the PostgreSQL project's own apt repository. The repository's signing key is checked
# against its published fingerprint before it is trusted (the build fails if it does not match), and the download tools are removed again afterwards. Only the client is installed:
# no server, no extra service. Without it the page says a backup cannot be made here; nothing else depends on it.
#
# Fingerprint VERIFIED 2026-11-24 (not taken on trust): (1) postgresql.org's own Debian instructions print B97B 0AFC AA1A 47F0 44F2 44A0 7FCC 7D46 ACCC 4CF8 for
# `gpg --show-key` of this very file; (2) the fingerprint computed from the downloaded ACCC4CF8.asc is the same; (3) the live apt.postgresql.org bookworm-pgdg InRelease
# is signed by that exact key (gpg: Good signature from "PostgreSQL Debian Repository", RSA key B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8). If the project ever rotates
# the key, this build fails closed instead of trusting the new one: re-verify against postgresql.org/download/linux/debian before changing the value.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl gnupg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /tmp/pgdg.asc \
 && test "$(gpg --show-keys --with-colons /tmp/pgdg.asc | awk -F: '$1=="fpr"{print $10; exit}')" = "B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8" \
 && install -d -m 0755 /usr/share/keyrings \
 && gpg --dearmor < /tmp/pgdg.asc > /usr/share/keyrings/pgdg.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-17 \
 && apt-get purge -y --auto-remove curl gnupg \
 && rm -rf /var/lib/apt/lists/* /tmp/pgdg.asc \
 && /usr/lib/postgresql/17/bin/pg_dump --version \
 && /usr/lib/postgresql/17/bin/pg_restore --version
# The Admin backup runs these two binaries BY PATH. Debian's /usr/bin/pg_dump is a Perl wrapper (postgresql-client-common) that chooses a version and reads cluster
# configuration; naming the real binaries removes that indirection, makes the version unambiguous and needs nothing but the client package.
ENV PG_DUMP_BIN=/usr/lib/postgresql/17/bin/pg_dump \
    PG_RESTORE_BIN=/usr/lib/postgresql/17/bin/pg_restore
# Staged database backups (compose mounts the named volume backup_staging here): private to the application user, never part of the image, removed by the application after a
# download or an hour.
RUN mkdir -p /var/lib/compass-tools/backups \
 && chown node:node /var/lib/compass-tools/backups \
 && chmod 0700 /var/lib/compass-tools/backups
# Same for the IP-geolocation database: compose mounts the named volume geoip_data here READ-ONLY. The directory exists with the same owner as in the
# tools image so a first-created volume gets one consistent ownership whichever service creates it.
RUN mkdir -p /var/lib/compass-tools/geoip && chown node:node /var/lib/compass-tools/geoip
# Defence in depth: a local .env must never be present in the image (the build context excludes it; this fails the build if one slipped in).
RUN ! find /app -maxdepth 2 \( -name '.env' -o -name '.env.*' \) ! -name '.env.example' | grep -q .
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 CMD ["node", "scripts/healthcheck.mjs"]
CMD ["node", "server.js"]
