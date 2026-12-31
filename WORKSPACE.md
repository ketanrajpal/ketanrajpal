# Nx workspace

The Next.js portfolio lives in apps/portfolio. The official @nx/next plugin infers build, dev and start. Vercel runs npm run build at the workspace root and reads apps/portfolio/.next. Keep Sanity settings in the existing Vercel project. Use Node 24. Native builds need Xcode 27.

| Nx project | Directory | Purpose |
| --- | --- | --- |
| portfolio | apps/portfolio | Next.js and Sanity |
| apple | apps/apple | Shared iPhone, iPad and Mac target |
| api | apps/api | Native-only gateway, deployed separately |
| sync | apps/sync | Daily recording archive and SQLite index |
| cloud | apps/cloud | Prisma models and isolated D1 staging tools |

Run `npm ci` followed by `npm run bootstrap` for development. Run `npx nx show projects`, `npm test` and `npx nx run-many -t check`. The site still builds with `npm run build`. Use `npx nx run apple:ios` and `npx nx run apple:mac` for unsigned Xcode checks.

The portal and archive use separate credentials. Keep owner settings, API keys, personal records, SQLite files, certificates, logs and environment files out of Git. Configure PERSONAL_OWNER_SHA256 in the native gateway's environment before deploying it. Do not place private credentials in the portfolio's Next.js environment.

The daily sync runs at 02:17 UTC. Set SYNC_ENABLED=false to pause it. Never run two scheduled archive writers. Use only manual Apple distribution workflows on the protected default branch with the owner's signing configuration.

Cloud staging uses a separate database and an internal Worker with public routes disabled. The migration reads from the archive and verifies the imported rows, leaving the live application untouched. Do not use the staging database as a production writer.

### API and staging database

Use Node 24 and run `npm run bootstrap` after installing the root dependencies.
Run `npx nx build api`, `npx nx test api`, and `npx nx test cloud`.
The API suite enforces 100% V8 coverage for all TypeScript handler and helper files.
The cloud suite checks the Prisma snapshot module with 100% Node line, function and branch coverage.
These thresholds do not measure the whole workspace. The API test also checks the 30-line
function limit in the API, staging code, associated tests and deployment script.

The Vercel portfolio and native API deploy separately from this repository.
The owner-only Deploy Personal workflow validates by default. Publishing packages compiled
JavaScript and the API dependency manifest, keeping the portfolio separate from archive credentials.
The daily sync still maintains the offline SQLite search index. Prisma reads and verifies
staging rows in D1 using the HTTP adapter. Only the schema bootstrap uses raw D1 SQL.
Staging is isolated from production and rejects conflicting snapshots.
