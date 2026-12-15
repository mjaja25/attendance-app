# DESIGN-SPECS.md — Living Design Baseline

This document defines the **baseline visual identity and UI guardrails** for the College Attendance Register. It is adaptable when requirements evolve, not a frozen pixel spec.

> **Source of truth:** `src/app/globals.css`, `src/app/layout.tsx`, and active components in `src/components/` govern exact hex values, spacing, breakpoints, and motion. When an approved change shifts a baseline trait, update this file in the same change and log a 1-line entry in `AGENTS.md`.

---

## 1. Visual Philosophy (Baseline)
Calm, airy, and scannable — a **Minimalist Academic Register (Navy & White)**. Pure white primary surface, crisp `1px` hairline dividers instead of boxed cards, borderless inline filter strips, square `4px` monogram avatars, and solid deep-navy primary CTAs. Color is reserved strictly for navigation focus, semantic attendance status (`P / A / L`), and shortage warnings.

---

## 2. Foundation Tokens (Summary — Verify in `src/app/globals.css`)
- **Typography (`src/app/layout.tsx`):** `Plus Jakarta Sans` for UI copy; `IBM Plex Mono` (`.tabular-mono` / `tabular-nums`) for roll numbers, tallies, dates, and numeric tables.
- **Surfaces & Borders:** `#FFFFFF` page canvas, `#F6F8FB` subtle outer backdrop & utility chips, `#F8FAFC` desktop hover, `#E5E9F0` hairlines, `#CBD5E1` control outlines.
- **Brand & Ink:** `#103778` deep navy primary/theme color (`#0B2859` hover), `#1A2233` primary ink, `#475569` secondary ink, `#64748B` muted ink, `#94A3B8` subtle ink.
- **Semantic Status:**
  - `P` (Present): fill `#3CB381`, daylight AA text `#1E7E57`, tint `#ECF8F2`
  - `A` (Absent / `< 75%` shortage): fill `#E14C4C`, daylight AA text `#C93636`, tint `#FDECEC`
  - `L` (Leave, counted as Present): fill & daylight AA text `#B45309`, tint `#FEF5E7`

---

## 3. Responsive Shell & Screen Overview
- **Mobile (`< 768px`):** Full-width `#FFFFFF` viewport with fixed 4-tab bottom bar (`Roll Call`, `Absentees`, `Monthly`, `Manage`) and sliding `2px` `#103778` active indicator. Form inputs stay `16px` below `md` to prevent iOS auto-zoom.
- **Desktop (`>= 768px`):** Centered architectural register column (`max-width: 820px`, `1px` side hairlines over `#F6F8FB`) with compact top navigation.
- **Top Utility Bar (`AppShell`):** `52px` white bar with college crest, college name, faculty/account trigger (opens `FacultyModal`, shows pending admin badge when applicable), context-specific right utility chip, and `2px` bottom activity bar.
- **Current Screens:**
  - `/` (**Roll Call**): Right chip = sync status (`SyncStatusChip`); inline filter strip (`InlineFilterStrip`), live tally + `3px` turnout bar, flat `P / A / L` rows (`36px` visual box inside `44px` touch target), sticky bottom CTA bar.
  - `/absentees` (**Absentees**): No top-right utility chip (Copy WhatsApp intentionally removed); inline filters; separated `Absent (A)` and `On Leave (L) — Counted as Present` sections; sticky bottom **`EXPORT ABSENTEES A4 PDF`**.
  - `/monthly` (**Monthly**): Right chip = `Lock Month` / `Month Locked` toggle; inline filters; tabular `Held | P | L | A | %` rows with `< 75%` highlighting and subject-wise views; sticky bottom **`EXPORT MONTHLY A4 PDF`**.
  - `/manage` (**Manage**): Right chip = `Import Excel`; sub-tabs `Students`, `Lists`, `Archived`, `College`.
  - `/admin` (**Admin**): Sub-tabs `requests`, `faculty`, `deactivated`, `departments` for role-gated administration.

---

## 4. Printable A4 PDF Baseline (`src/lib/pdf-generator.ts`)
- Client-side `pdfmake`, toner-friendly white A4 with `12mm` margins (`34pt`).
- **Portrait:** Daily Attendance Register & Daily Absentees Statement.
- **Landscape:** Monthly Consolidated Statement (`Held | P | L | A | %`, `< 75%` shortage tint, subject-wise grid).
- Institutional crest header, calibrated low-opacity centered watermark (stays readable behind subtle zebra rows), `#103778` navy accents, `0.5pt` `#CBD5E1` hairlines, and Faculty / HOD signature footer.

---

## 5. Guardrails *(change only with explicit approval)*
1. **No card soup:** Keep student rows flat on `#FFFFFF` separated by `1px` hairlines — never floating `rounded-xl shadow-md` cards.
2. **No heavy filter boxes:** Keep borderless inline dropdown strips with vertical hairline separators.
3. **No visual bloat:** No decorative gradients, glassmorphism, neon shadows, or emojis in headings. Functional `1px–2px` progress/activity sweeps are fine.
4. **Motion discipline:** Keep transitions short and subtle, and honor `prefers-reduced-motion`.
5. **Tabular numbers:** Always apply `tabular-nums` / `.tabular-mono` on roll numbers, tallies, dates, and monthly columns.
6. **Mobile hygiene:** Maintain zero horizontal overflow at `375px` and WCAG AA daylight contrast on light surfaces.
