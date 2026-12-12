# College Attendance Register PWA

Offline-first College Attendance Management Register built with Next.js App Router, TypeScript, Tailwind CSS, Dexie.js (IndexedDB), `pdfmake`, and optional Supabase multi-teacher sync.

## Features
- **Offline-First Storage:** All semesters, classes, subjects (with Elective student subsets), periods, students, registers, and month locks live locally in IndexedDB and work offline.
- **Leave = Present Calculation:** Enforces `Attendance % = ((P + L) / (P + A + L)) * 100` with `< 75%` shortage tracking and historical archived-student retention.
- **4 Minimalist Register Screens:**
  - **Roll Call (`/`):** Fast P/A/L marking, live tally, elective filtering, quick student add, and Class-wise / Date-wise / Period-wise A4 PDFs.
  - **Absentees (`/absentees`):** Separated `Absent (A)` and `On Leave (L) — Counted as Present` lists, 1-tap WhatsApp copy, and A4 PDF export.
  - **Monthly (`/monthly`):** Class-wise and Subject-wise (Summary & Date Grid) statements, Month Lock with audit stamps, and A4 Landscape PDF export.
  - **Manage (`/manage`):** Student CRUD with unique active roll guard, Bulk CSV paste/import, Lists manager, Soft-Archive & Restore, JSON backup/restore, and optional Demo Data loader.

## Local Development & Verification

```bash
npm install
npm run test       # Vitest unit tests
npm run typecheck  # Strict TypeScript check
npm run lint       # ESLint check
npm run build      # Production static/app build
npm run start      # Run production server locally on http://localhost:3000
```

## Production Deployment (Vercel + Optional Supabase Sync)

1. **Deploy App over HTTPS (Required for PWA & Service Worker):**
   - Import `mjaja25/attendance-app` into Vercel (or any Node/Next.js HTTPS host).
2. **Optional Multi-Teacher Supabase Sync & Auth:**
   - Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in the SQL Editor.
   - In Supabase Authentication, add faculty accounts (or enable email signup) — each user automatically receives an active row in `public.faculty_profiles`.
   - Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in your Vercel project environment variables (see `.env.example`), or enter them per-device in **Manage → College**.
   - Faculty sign in via the top-left profile button to enable bidirectional push/pull sync across devices.
3. **Install on Faculty Phones:**
   - **Android Chrome:** Open the HTTPS URL → tap **Install app** (or **⋮ → Add to Home screen**).
   - **iPhone / iPad Safari:** Open the HTTPS URL → tap **Share → Add to Home Screen**.
