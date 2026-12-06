# GitHub Actions responsibilities

- **`.github/workflows/ci.yml`** runs on pull requests and pushes to `main` (and optional `workflow_dispatch`). It consists of 4 fast core gates (`quality-gates`, `unit-test-gates`, `build-and-smoke`, `postgresql16-core-gate`) plus the `release-gates` summary check (`Release gates`), totaling 8 runner executions instead of the legacy 56-job matrix.
- **`.github/workflows/ci-full-matrix.yml`** is `workflow_dispatch`-only and preserves the full multi-shard PostgreSQL 16 verification matrix for major release rehearsals when explicitly triggered.
- **`.github/workflows/deploy-production.yml`** remains the sole manual production deployment workflow and requires a clean exact-SHA local release receipt from `pnpm release:local` / `pnpm deploy:local`.
