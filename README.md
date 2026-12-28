# College Attendance Register PWA

Offline-first College Attendance Management Register built with Next.js App Router (`output: "export"`), TypeScript, Tailwind CSS, Dexie.js (IndexedDB), `pdfmake`, and optional Supabase multi-teacher sync.

## Features
- **Offline-First Storage:** All semesters, classes, subjects (with Elective student subsets), periods, students, registers, and month locks live locally in IndexedDB and work offline.
- **Leave = Present Calculation:** Enforces `Attendance % = ((P + L) / (P + A + L)) * 100` with `< 75%` shortage tracking and historical archived-student retention.
- **4 Minimalist Register Screens:**
  - **Roll Call (`/`):** Fast P/A/L marking, live tally, elective filtering, quick student add, and Class-wise / Date-wise / Period-wise A4 PDFs.
  - **Absentees (`/absentees`):** Separated `Absent (A)` and `On Leave (L) — Counted as Present` lists and A4 PDF export.
  - **Monthly (`/monthly`):** Class-wise and Subject-wise (Summary & Date Grid) statements, Month Lock with audit stamps, and A4 Landscape PDF export.
  - **Manage (`/manage`):** Student CRUD with unique active roll guard, Bulk CSV paste/import, Lists manager, Soft-Archive & Restore, JSON backup/restore, and optional Demo Data loader.

## Local Development & Verification

```bash
npm install
npm run test       # Vitest unit tests
npm run typecheck  # Strict TypeScript check
npm run lint       # ESLint check
npm run build      # Generates static Cloudflare Pages bundle in out/
npm run start      # Serves out/ locally on http://localhost:3000
```

## Free Hands-Free Deployment on Cloudflare Pages

This repository exports a static PWA bundle (`out/`) with native security and Service Worker headers in [`public/_headers`](./public/_headers):

1. **Recommended — Cloudflare Pages Git Integration (Zero Tokens to Manage):**
   - In Cloudflare Dashboard → **Workers & Pages → Create**, scroll to **Looking to deploy Pages? → Get started → Import an existing Git repository**, and select `mjaja25/attendance-app` (do not use the Workers *Import a repository* flow).
   - **Framework preset:** `None` (or `Next.js (Static HTML Export)` — do not pick standard `Next.js` SSR).
   - **Build command:** `npm run build`
   - **Build output directory:** `out`
   - Optional environment variables: `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
   - Every push to `main` builds and deploys automatically over HTTPS.

2. **Optional — GitHub Actions Wrangler Deploy:**
   - Set GitHub repository variable `ENABLE_CF_ACTIONS_DEPLOY=true` and secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (plus optional Supabase secrets).

## Optional Multi-Teacher Supabase Sync & Auth

1. Create a free Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in the SQL Editor.
2. In Supabase **Authentication → URL Configuration**, set **Site URL** to your deployed app URL (e.g. `https://mt-tiyi-college-attendance.pages.dev`) and add `https://mt-tiyi-college-attendance.pages.dev/**` to **Redirect URLs** so confirmation links do not redirect to `localhost:3000`.
3. Add faculty users in Supabase Authentication (each user automatically receives an active row in `public.faculty_profiles`).
4. Either set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in Cloudflare Pages environment variables, or paste them per device in **Manage → College**.
5. Faculty sign in via the top-left profile button to enable bidirectional push/pull sync across devices.
6. **Prevent Free-Tier Auto-Pause:** Add `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` as GitHub repository secrets so [`.github/workflows/supabase-keepalive.yml`](./.github/workflows/supabase-keepalive.yml) pings `public.keepalive()` every Monday and Thursday.
7. **Automate Migrations & Edge Functions on Push:** Add two GitHub repository settings so [`.github/workflows/deploy-supabase.yml`](./.github/workflows/deploy-supabase.yml) automatically applies any new SQL files in `supabase/migrations/` (via [`scripts/apply-supabase-migrations.mjs`](./scripts/apply-supabase-migrations.mjs)) and deploys every Edge Function in `supabase/functions/` whenever you push to `main`:
   - **Secret `SUPABASE_ACCESS_TOKEN`:** Create a scoped personal access token in Supabase Dashboard → **Account → Access Tokens** restricted to this project (database write + edge functions write).
   - **Variable `SUPABASE_PROJECT_REF`:** Your project ref (e.g. `xpppklekbpkpltpkmthf`).
   - Run anytime manually from **GitHub → Actions → Deploy Supabase Migrations & Functions → Run workflow**.

## Install on Faculty Phones
- **Android Chrome:** Open the HTTPS `*.pages.dev` URL → tap **⋮ → Add to Home screen** (or **Install and create shortcut** / **Install app**) → choose **Install** (not *Create shortcut*) so it opens as a standalone app.
- **iPhone / iPad Safari:** Open the HTTPS `*.pages.dev` URL in Safari → tap **Share → Add to Home Screen** → leave **Open as Web App** turned **ON** (if shown) → tap **Add**.
