# Project: Hymns Generator + LDS RAG Tool

## What this repo is

A Cloudflare Worker (Hono + D1) serving the frontend in `public/`. The FastAPI code (`app.py`, `api/`, `auth/`, `database/`, `hymns/`, `rag/`) is the previous backend, kept for reference only.

1. **Italian Hymns API** — smart hymn selection for LDS wards in Italy. Existing, production. See `README.md`.
2. **LDS RAG Tool (legacy)** — the in-repo `rag/` package remains for reference. This module is superseded by `../rag-chat` (app) and `../lds-scraper` (corpus pipeline); all new RAG work goes to those repos. See `docs/lds-rag/` for historical context.

## Stack

- **Framework**: Hono on Cloudflare Workers (`src/`)
- **Database**: D1, schema in `migrations/`
- **Auth**: JWT-based, role hierarchy (superadmin → area → stake → ward)
- **Deployment**: `lds.tommasolopiparo.com`

## Key commands

```bash
pnpm install
pnpm dev           # needs JWT_SECRET in .dev.vars
pnpm typecheck
pnpm run deploy
npx wrangler d1 migrations apply strumenti-lds --local   # or --remote
```

## LDS RAG legacy reference

New RAG work belongs in `../rag-chat` (app) and `../lds-scraper` (corpus pipeline). The in-repo module is legacy.

For historical context, read `docs/lds-rag/` in this order:
1. `overview.md` — goals and what it does
2. `architecture.md` — stack choices and design decisions
3. `data-sources.md` — sources, scraping strategy
4. `build-plan.md` — phased plan with status

## Conventions

- Routes go in `src/index.ts`, hymn selection rules in `src/hymns.ts`
- Pages go in `public/`, their assets in `public/static/` (HTML + CSS + vanilla JS, matching existing style)
- Commit style: `feat:`, `fix:`, `chore:`, `docs:`
