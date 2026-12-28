# AGENTS.md — Living Repository Contract

This file is a **tiered living document**, not a frozen build prompt. Follow existing foundations, keep factual sections aligned with the code, and change core invariants only with explicit user approval.

---

## Tier 1 — Core Invariants *(change only with explicit user approval)*

1. **Offline-First & Static Export:** Next.js App Router is configured with `output: "export"` (`images.unoptimized: true`). All domain data lives locally in IndexedDB via Dexie. Optional Supabase sync must remain additive and must never break offline workflows.
2. **Attendance Math (`Leave = Present`):**
   - `held = P + A + L`, `attended = P + L`
   - `percentage = held === 0 ? 0 : Math.round((attended / held) * 1000) / 10` (UI may display `—` when `held === 0`)
   - Shortage threshold: `percentage < 75` (`src/lib/attendance-math.ts`)
3. **Roll Numbers & Roster Ordering:** Natural numeric sorting (`compareRollNumbers`). Active roll numbers must be unique per class (case-insensitive, trimmed). Archived students do not block roll-number reuse.
4. **History Preservation & Safe Deletion:** Default to soft-archive (`is_archived`) with restore. Permanent deletion is allowed **only** for already-archived students or subjects with zero linked attendance records/sessions, exact name confirmation, a `deletion_tombstones` record, and required role/ownership checks.
5. **Month Locks & Audit Stamps:** Locked months must guard attendance edits/saves and record audit metadata (`updated_by`, lock actor/timestamps).
6. **Client-Side Offline A4 PDFs:** Daily Register, Daily Absentees, and Monthly Consolidated PDFs are generated client-side with `pdfmake` and must work offline.
7. **Explicit Exclusions:**
   - **No plain-text WhatsApp copy feature** on Absentees — the A4 PDF export is used for sharing in groups. Do not re-add it unless explicitly requested.

---

## Tier 2 — Current Architecture & Commands *(keep synced as code evolves)*

- **Stack:** Next.js 15 (App Router), React 19, TypeScript (strict), Tailwind CSS v4, Dexie 4 (`dexie-react-hooks`), `pdfmake`, `xlsx` (SheetJS), `@supabase/supabase-js`, `lucide-react`, Vitest (`fake-indexeddb`). Node `>=22`.
- **Routes (`src/app/`):**
  - `/` — `RollCallView` (daily P/A/L marking, elective subsets, inline filters, tally, daily PDF exports)
  - `/absentees` — `AbsenteesView` (separated `Absent (A)` and `On Leave (L) — Counted as Present`, class-wise/period-wise grouping, A4 PDF export)
  - `/monthly` — `MonthlyView` (class-wise & subject-wise consolidation, month lock toggle, A4 landscape PDF export)
  - `/manage` — `ManageView` (sub-tabs: `Students`, `Lists`, `Archived`, `College`; Excel/CSV import via `ImportExcelModal`)
  - `/admin` — `AdminPortalView` (sub-tabs: `requests`, `faculty`, `deactivated`, `departments`)
- **IndexedDB (`src/lib/db.ts`, DB `college_attendance_register_v1`, schema v3, 12 tables):**
  - `semesters`, `classes`, `subjects`, `subject_enrollments`, `periods`, `timetable_slots`, `students`, `attendance_sessions`, `attendance_records`, `locked_months`, `sync_queue`, `deletion_tombstones`
  - First-launch `ensureSeeded()` initializes starter master data only (semesters, classes, periods — no demo students) and respects the cleared seed preference.
- **Key Modules (`src/lib/`):** `academic.ts`, `admin.ts`, `attendance-math.ts`, `college-logo.ts`, `date-utils.ts`, `db.ts`, `departments.ts`, `excel-import.ts`, `haptics.ts`, `pdf-generator.ts`, `settings.ts`, `sync.ts`, `types.ts`, `view-cache.ts`.
- **Backend & Scripts:**
  - `supabase/schema.sql`, `supabase/migrations/`, `supabase/functions/admin-delete-faculty/`
  - `scripts/generate-sw-precache.mjs` (runs after `next build`), `scripts/serve-out.mjs`, `scripts/apply-supabase-migrations.mjs`
- **Commands:**
  - `npm run dev` — local dev server (`next dev --turbopack`)
  - `npm run test` — Vitest unit/integration suite
  - `npm run typecheck` — `tsc --noEmit`
  - `npm run lint` — `eslint .`
  - `npm run build` — static export to `out/` + SW precache generation (`npm run start` serves `out/`)

---

## Tier 3 — Design Baseline

Read [DESIGN-SPECS.md](./DESIGN-SPECS.md) for the stable visual identity and UI guardrails. Treat `src/app/globals.css`, `src/app/layout.tsx`, and live components as the **source of truth** for exact hex values, spacing, breakpoints, and interactions.

---

## Adaptation & Change Protocol

- **Adapt with intent, not on whims:** Do not silently alter Tier 1 invariants, remove existing capabilities, or re-add explicitly excluded features.
- **Trust code on unrequested drift:** If you notice a mismatch between docs and code outside your current task scope, follow the current code/tests and flag the drift to the user instead of reverting working features to match stale prose.
- **Sync docs in the same change:** When an approved task changes an invariant, route, DB table, exclusion, or baseline design trait, update the relevant section of `AGENTS.md` / `DESIGN-SPECS.md` and append a 1-line dated entry to the Decision Log below.
- **Stay concise:** Keep these docs short and durable. Do not turn them back into step-by-step build prompts or exhaustive file listings.

---

## Decision Log

| Date | Change | Reason |
| --- | --- | --- |
| 2026-12-15 | Removed Copy WhatsApp feature and recorded explicit exclusion | Redundant; A4 PDF export is already used for sharing in groups. |
| 2026-12-15 | Replaced 5-phase build prompt with tiered living docs aligned to codebase (v3 DB, 12 tables, `/admin`, Excel import, `Plus Jakarta Sans`) | Previous specs contradicted each other and lagged behind the app. |
| 2026-12-27 | Updated active `P`/`A` status fill tokens in `DESIGN-SPECS.md` & `globals.css` (`#3CB381` → `#1E7E57`, `#E14C4C` → `#C93636`) | Achieve >= 4.5:1 WCAG AA contrast for white text on active Roll Call status buttons. |
