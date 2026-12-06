# Stage 1 contract workbench backend verification

The backend candidate is `841db297b0837c028c0ad6c0aa5d6f61e18ea56f` on `codex/refactor-s1-backend`. Its verification tier is T1.

| Check | Result |
| --- | --- |
| `pnpm --filter @jiangkong/shared-domain build` | Exit 0 |
| `pnpm --filter @jiangkong/api build` | Exit 0 |
| `pnpm --filter @jiangkong/api typecheck` | Exit 0 |
| `pnpm --filter @jiangkong/api lint` | Exit 0 |
| `pnpm --filter @jiangkong/api check:business-errors` | Exit 0 |
| API Jest with `--runTestsByPath` | Exit 0, 25 suites, 880 tests passed, 9 existing legacy PDF tests skipped |
| Runtime route, usage, mutation authority and capability matrix checks | Exit 0, 918 routes, zero unclassified routes and zero capability blockers |
| Isolated PostgreSQL 16 and Chromium smoke | Exit 0, container cleanup verified |

The Jest run included all changed specs and the contract draft, approval withdrawal, rich lifecycle, HTML, PDF, archive, file, multipart and write-freeze regressions. The PostgreSQL smoke used a disposable Prisma schema, a restricted login, synthetic company and contract data, and local private storage. It verified concurrent numbering, duplicate rejection, amount and party snapshots, zero legacy bill rows, contract detail, an uploaded scan, actual approval submission and Chromium A4 PDF output. The isolated run covered the new backend path and used a schema fixture in place of the full migration history.

A linked supplement is an independent draft that carries the original contract and version reference. Contract numbers use the existing database-wide uniqueness constraint. The workbench carries all three relationship values. Rich PDF approval continues to enforce the existing project signing authority and its in-ledger archive rules. Upward and affiliate formalization retain their established routes.
