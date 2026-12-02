# The same pinned bases already used by the repository's qualification image.
FROM node:20.20.2-bookworm-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0 AS node
FROM postgres:16@sha256:ca0bd484cb98bf4b24eb1010e73fb3fcbd6714d240fbc1a10eea5b7dbecb641d
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# Installed by the existing frozen-lockfile CI step; no additional dependencies.
COPY node_modules/.pnpm /qualification/source/node_modules/.pnpm
# pnpm files can be copied with owner-only permissions from the build host.
RUN chmod -R a+rX /qualification/source/node_modules/.pnpm
# Source and installed workspace links are fixed by the checked-out CI SHA.
COPY package.json pnpm-workspace.yaml /qualification/source/
COPY services/api /qualification/source/services/api
COPY packages/shared-domain /qualification/source/packages/shared-domain
WORKDIR /qualification/source/services/api
RUN node /qualification/source/node_modules/.pnpm/prisma@5.22.0/node_modules/prisma/build/index.js generate --schema prisma/schema.prisma \
 && cd /qualification/source/packages/shared-domain \
 && node -e 'require(require.resolve("typescript/bin/tsc", {paths:[process.cwd()]}))'
