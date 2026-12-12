You are building a production-grade, offline-first College Attendance Management System PWA (installable on Android & iOS) for college faculty.

Before writing any code, read both `AGENTS.md` and `DESIGN-SPECS.md` in the project root completely. Treat `AGENTS.md` as the hard engineering/domain contract and `DESIGN-SPECS.md` as the hard visual contract. Strictly adhere to the polished legacy institutional ERP aesthetic (deep navy `#1B3B6F` header, cool steel-grey `#EDF1F5` backdrop, crisp `1px` bordered white panels, tight `2px–4px` corners, full-gridline zebra tables, `IBM Plex Sans` + `IBM Plex Mono`, zero gradients or puffy SaaS cards) and the `Leave = Present` calculation rules.

Execute the build in 5 sequential phases, verifying each phase before moving on:

### Phase 1 — Scaffold, Institutional Design System & Offline Database
1. Initialize Next.js (App Router, TypeScript strict, Tailwind CSS) loading `IBM Plex Sans` and `IBM Plex Mono` via `next/font/google`.
2. Add all CSS custom properties and table/button utility styles from `DESIGN-SPECS.md` in `globals.css`.
3. Configure PWA support (`manifest.webmanifest`, offline app-shell service worker, iOS Home Screen meta tags with `#1B3B6F` theme color).
4. Implement the Dexie.js IndexedDB layer (`src/lib/db.ts`) for all 9 tables in `AGENTS.md`:
   - Natural roll-number sorting (`compareRollNumbers`).
   - Realistic pre-seeded college demo dataset (2 Semesters, 2 Classes, 4 Subjects including 1 Elective, 5 Periods, 15 Students, and 5 days of P/A/L sessions) auto-seeded on first launch with a 1-click "Reset / Clear Sample Data" control in Manage.
   - `sync_queue` + optional Supabase sync adapter (`src/lib/sync.ts`) + `supabase/schema.sql`.
5. Build pure math helpers (`src/lib/attendance-math.ts`) enforcing `Leave = Present` (`((P + L) / (P + A + L)) * 100`) and write Vitest unit tests covering all edge cases.

### Phase 2 — Screen 1: Daily Roll Call (`Take Attendance`)
1. Build the solid navy `#1B3B6F` Institutional Header (`COLLEGE ATTENDANCE SYSTEM`, college/department subtitle, online/offline sync badge, and quick faculty profile switcher for audit stamps) + responsive navigation (horizontal tab bar on desktop, fixed 4-tab bar on mobile).
2. Build the bordered `SESSION SELECTION` panel with explicit labels above crisp dropdowns for **Semester -> Class -> Subject -> Period** plus **Date**, with a quick `+ Edit Lists` link.
3. Build the segmented 5-metric summary bar (`Total | Present | Absent | Leave | Attendance %`).
4. Build the full-gridline zebra-striped student register table:
   - Auto-loads active students for the selected Class (respecting Elective custom student subset if enabled), sorted naturally by Roll No.
   - Loads saved statuses when `(date, class_id, subject_id, period_id)` already exists (showing an inline `"Editing Saved Register"` notice); defaults new sessions to `P`.
   - Crisp `3px`-radius boxed `P` (`#1E7E4D`), `A` (`#C62828`), and `L` (`#1D6FA5`) toggles with subtle `#FDECEC` tint on absent rows.
   - Inline toolbar for Roll/Name search, `Mark All Present`, and `+ Add Student` modal.
5. Sticky bottom action bar: solid navy `Save Register` + bordered `Export A4 PDF` (supporting class-wise, period-wise, and date-wise daily exports). Respect locked months cleanly.

### Phase 3 — Screen 2: Daily Absentees & Screen 3: Monthly Consolidation
1. **Daily Absentees Screen:**
   - Filter by Date + mode switch between **Class-wise** (all periods of a class on that date, grouped by period) and **Period-wise** (all classes for a chosen period/date).
   - Render **`Absent (A)`** students in the primary gridded table, followed by a clearly separated **`On Leave (L) — Counted as Present`** table beneath it.
   - 1-tap **"Copy for WhatsApp"** plain-text formatter and 1-tap **"Export Absentees PDF"**.
2. **Monthly Consolidation Screen:**
   - Filter by Month (`YYYY-MM`), Semester, Class, and report type: **Class-wise (All Subjects Combined)** vs. **Subject-wise (Date/Session Matrix + Summary)**.
   - Full-gridline tabular table showing `Roll | Student Name | Held | P | L | A | %` with `<75%` rows softly highlighted in `#FDECEC`.
   - Include **"Lock / Unlock Month"** toggle with audit stamp and 1-tap **"Export Monthly A4 PDF"** (Landscape).

### Phase 4 — Screen 4: Master Data Manager (`Manage`)
1. Clean classic sub-tabs: **Students**, **Dropdown Lists (Semesters / Classes / Subjects / Periods)**, **Recently Archived**, and **Institution & Backup**.
2. **Students Tab:** Filter by Semester/Class, inline edit Name & Roll No, enforce unique active roll numbers per class, soft-archive action (never hard delete), display `Last edited by ...` audit stamp, and **Bulk Paste / CSV Import** modal (`Roll, Name` lines with live preview & duplicate check).
3. **Dropdown Lists Tab:** Add, rename, reorder, and soft-archive Semesters, Classes, Subjects (with **Elective / Custom Student Subset** checkbox selector), and Periods.
4. **Recently Archived Tab:** List all soft-deleted items grouped by type with 1-tap **Restore**.
5. **Institution & Backup Tab:** Configure College Name, Department, Faculty Name (for audit stamps & PDF signatures), view Supabase sync status, and Export/Import full JSON backup locally.

### Phase 5 — Client-Side Offline A4 PDF Engine (`pdfmake`) & Final Verification
1. Implement `src/lib/pdf-generator.ts` using `pdfmake` generating 3 official, toner-friendly A4 templates matching Section 6 of `DESIGN-SPECS.md`:
   - **Daily Attendance Register (A4 Portrait)** — class-wise, period-wise, or date-wise.
   - **Daily Absentees Statement (A4 Portrait)** — primary `Absent (A)` table + separate `On Leave (L)` table.
   - **Monthly Consolidated Statement (A4 Landscape)** — class-wise summary or subject-wise date grid with `Held | P | L | A | %`, `<75%` shortage summary, and Faculty/HOD signature lines.
2. Verify 100% offline PDF download/print compatibility on mobile Chrome and Safari.
3. Run `npm run typecheck`, `npm run lint`, and all unit tests; resolve every error or warning.
4. Audit the finished build against every item in `AGENTS.md` and `DESIGN-SPECS.md` (zero horizontal overflow at `375px`, crisp `1px` table gridlines, tight `2px–4px` corners, zero gradients/bloat) and summarize how to run and deploy.