# Contributing to Campus API (`workspace_campus-api`)

1. Branch off `main` (`feat/*`, `fix/*`, `docs/*`).
2. Never commit `.env`, database credentials, or real institution secrets. Update `.env.example` when introducing configuration keys.
3. Enforce multi-tenant boundaries (`universityId` / `userId`) and explicit DTO `class-validator` decorators on all endpoints.
4. Run all local checks before opening a PR:

```powershell
pnpm prisma:generate
pnpm lint
npx tsc --noEmit
pnpm test
pnpm build
```
