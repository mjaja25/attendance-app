# DESIGN-SPECS.md — Minimalist Academic Register (Navy & White)

## 1. Visual Philosophy
Airy, crisp, and effortlessly scannable—modeled on clean modern mobile academic utilities. Pure white canvas, generous row breathing room, ultra-light `1px` hairline dividers instead of boxed cards, borderless inline dropdown strips, `4px` square monogram avatars, and solid deep-navy primary actions. Color appears strictly for semantic attendance status (`P / A / L`) and shortage warnings.

---

## 2. Color Tokens (Exact Hex Values)

### Surfaces & Hairlines
- `--surface-page`: `#FFFFFF` (Pure white primary application canvas)
- `--surface-subtle`: `#F6F8FB` (Utility chips like `Offline Synced`, `Copy WhatsApp`, `Lock Month`, `Bulk CSV`, period tags)
- `--surface-hover`: `#F8FAFC` (Subtle row hover on desktop)
- `--border-hairline`: `#E5E9F0` (Horizontal row dividers, vertical inline filter separators, bottom nav top rule)
- `--border-control`: `#CBD5E1` (Inactive `P / A / L` button outline, secondary button border)

### Brand & Ink
- `--navy-primary`: `#103778` (Active top/bottom tab indicator & label, default monogram avatar fill, solid primary CTA buttons)
- `--navy-hover`: `#0B2859` (Primary CTA hover/press state)
- `--ink-primary`: `#1A2233` (Student names, selected filter values, primary headings)
- `--ink-secondary`: `#475569` (Table column headers, inactive `P / A / L` letters, secondary labels)
- `--ink-muted`: `#64748B` (Roll numbers, muted tabs, inline filter micro-labels, audit stamps)
- `--ink-subtle`: `#94A3B8` (Inactive bottom nav icons, search placeholder, footnotes)
- `--ink-inverse`: `#FFFFFF` (Monogram initials, active status letters, CTA button text)

### Semantic Status Colors
- **Present (`P`) — Mint Emerald:** `#3CB381` (Active `P` square fill, healthy `>= 75%` percentage text, `Offline Synced` dot), tint `#ECF8F2`
- **Absent (`A`) — Crimson Red:** `#E14C4C` (Active `A` square fill, absent student monogram avatar, `ABSENT (A)` header, `< 75%` percentage & shortage avatar), tint `#FDECEC`
- **Leave (`L` — Counted Present) — Warm Amber:** `#E89830` (Active `L` square fill, on-leave student monogram avatar, `ON LEAVE (L)` header), tint `#FEF5E7`

---

## 3. Geometry & Elevation Rules
- **Zero Floating Cards / Zero Blurry Drop Shadows:** Content rows sit directly on `#FFFFFF` separated by `1px solid #E5E9F0` full-width hairlines. Use `box-shadow: none` everywhere except a crisp `0 -1px 0 #E5E9F0` sticky bottom separator and subtle `0 8px 24px rgba(16, 55, 120, 0.12)` on modals/drawers.
- **Tight `4px` Corner System:**
  - Student monogram avatars (`38px x 38px`): `border-radius: 4px`
  - `P / A / L` status toggle buttons (`36px x 36px` visual, `>= 40px` tap target): `border-radius: 4px`
  - Primary full-width Deep Navy CTAs (`height: 46px`): `border-radius: 4px`
  - Top-right utility chips & period tags (`P1, P2`, `Offline Synced`): `border-radius: 4px`
  - Student list rows & filter strips: `border-radius: 0px`
- **NEVER** use puffy `rounded-xl` / `rounded-2xl` cards, pill CTAs, gradients, or glassmorphism.

---

## 4. Typography (Google Fonts via `next/font/google`)
- **Primary UI, Tabs & Student Names:** `Plus Jakarta Sans` (weights `500`, `600`, `700`) — clean, open, legible for long Indian names at mobile scale.
- **Roll Numbers, Tallies, Dates & Monthly Grids:** `IBM Plex Mono` (weights `500`, `600`) with `font-variant-numeric: tabular-nums`.

### Type Scale
- **Top Context Tabs:** `14px`, `600` (active `#103778`, inactive `#64748B`)
- **Filter Micro-Label:** `11px`, `500`, `#64748B` (e.g., `Sem`, `Class`, `Subj`, `Period`)
- **Filter Value:** `13.5px`, `700`, `#1A2233` with tiny `12px` down chevron
- **Student Name:** `14.5px`, `600`, `#1A2233`, line-height `1.3`
- **Roll Number / Audit Stamp:** `12px` mono `500`, `#64748B`
- **Section Micro-Header (`ABSENT (A)`, `ON LEAVE (L)`):** `11.5px`, `700`, uppercase, tracking `0.06em`
- **Primary CTA Text:** `13.5px`, `700`, uppercase, tracking `0.04em`, `#FFFFFF`

---

## 5. Layout Shell & Page-by-Page Blueprints

### Global Shell (Mobile-First + Clean Desktop Adaptation)
- **Mobile (`< 768px`):** Full-width `#FFFFFF` viewport (`max-width: 100%`) with fixed bottom 4-tab navigation (`Roll Call`, `Absentees`, `Monthly`, `Manage`). Active tab displays `#103778` icon + bold label + crisp `2px` `#103778` top indicator line centered above the tab.
- **Desktop (`>= 768px`):** Centered architectural register column (`max-width: 820px`, `border-left` & `border-right: 1px solid #E5E9F0` on a calm `#F6F8FB` outer backdrop) with compact top navigation bar so the app stays focused and crisp on laptops without stretching rows across ultrawide screens.

### Global Top Utility Bar (All 4 Screens)
- Height `52px`, pure white, left-aligned minimal Settings / Faculty Profile icon (`20px`, `#475569`), right-aligned context-specific outlined utility chip (`background: #F6F8FB`, `border: 1px solid #E5E9F0`, `border-radius: 4px`, `height: 30px`, `font-size: 12px`, `font-weight: 600`):
  - **Roll Call:** `● Offline Synced` (green dot `#3CB381`) or `● Pending Sync` (amber dot `#E89830`)
  - **Absentees:** `Copy WhatsApp` (with copy icon)
  - **Monthly:** `Lock Month` / `Month Locked` (with padlock icon)
  - **Manage:** `Bulk CSV` (with upload icon)

### Borderless Inline Filter Strip (Signature Pattern)
- Horizontal flex bar (`padding: 10px 16px`, `border-bottom: 1px solid #E5E9F0`) containing borderless native-backed dropdown triggers separated by `1px solid #E5E9F0` vertical dividers (`height: 28px`).
- Each slot stacks a muted micro-label (`Sem`, `Class`, `Subj`, `Period`) directly above the bold selected value + crisp downward triangle (`▾`). No heavy grey boxes around selectors.

---

### Page 1 — Daily Roll Call (`Roll Call`)
1. **Top Context Tabs:** `Roll Call` (active `#103778` with `2px` bottom underline) | `Absentees` | `Monthly`.
2. **Inline Filter Strip:** `Sem ▾` | `Class ▾` | `Subj ▾` | `Period ▾`.
3. **Inline Live Tally & Date Strip (`border-bottom: 1px solid #E5E9F0`):**
   - Left: `Total 42 • ● P 38 • ● A 2 • ● L 2 • 95.2%` (colored `6px` status dots, tabular numbers).
   - Right: Compact outlined date trigger (`[cal] 11 Dec ▾`) + subtle search/filter icon button (expands inline search + `Mark All P` + `+ Add Student` strip when tapped).
4. **Airy Student Rows (`padding: 12px 16px`, `border-bottom: 1px solid #E5E9F0`):**
   - **Left:** `38px x 38px` `4px`-radius monogram square showing first initial (`#103778` when `P`, `#E14C4C` when `A`, `#E89830` when `L`).
   - **Center:** Student Full Name (`14.5px` semi-bold) above Roll No (`12px` mono) and optional subtle monthly `%` (`112A001 • 88%`).
   - **Right:** Three `36px x 36px` (`4px` radius, `6px` gap) `P / A / L` square toggles:
     - Inactive: `#FFFFFF` fill, `1px solid #CBD5E1`, `#475569` bold letter.
     - Active `P`: `#3CB381` fill, white bold letter.
     - Active `A`: `#E14C4C` fill, white bold letter.
     - Active `L`: `#E89830` fill, white bold letter.
5. **Sticky Bottom CTA:** Full-width `#103778` `4px`-radius button (`height: 46px`): **`SAVE & EXPORT DAILY PDF`** (saves instantly offline; tapping the secondary chevron or opening the export sheet lets faculty choose Class-wise, Period-wise, or Date-wise A4 PDF, or Save Only).

### Page 2 — Daily Absentees (`Absentees`)
1. **Top Utility Right Chip:** `Copy WhatsApp` (1-tap formatted text copy with toast confirmation).
2. **Inline Filter Strip:** `Date ▾` | `Group (Class-wise / Period-wise) ▾` | `Sem ▾` | `Class ▾`.
3. **Section 1 — Absent (`A`):**
   - Crimson uppercase micro-header: `ABSENT (A) — N STUDENTS`.
   - Airy hairline rows: `#E14C4C` square monogram, Student Name + Roll No, right-aligned subtle `#F1F5F9` `4px` period chip (`P1, P2`).
4. **Section 2 — On Leave (`L`):**
   - Separated by clean spacing + hairline divider; amber uppercase micro-header: `ON LEAVE (L) — COUNTED AS PRESENT (N)`.
   - Airy hairline rows: `#E89830` square monogram, Student Name + Roll No, right-aligned `#F1F5F9` `4px` period/note chip (`P1–P4`).
5. **Sticky Bottom CTA:** Full-width `#103778` button: **`EXPORT ABSENTEES A4 PDF`**.

### Page 3 — Monthly Consolidation (`Monthly`)
1. **Top Utility Right Chip:** `Lock Month` / `Month Locked` toggle.
2. **Inline Filter Strip:** `Month ▾` | `View (Class-wise / Subject-wise) ▾` | `Sem ▾` | `Class ▾` (+ `Subject ▾` when Subject-wise is selected).
3. **Compact Tabular Header Row (`border-bottom: 1px solid #E5E9F0`):**
   - `STUDENT` (left) | `HELD   P   L   A   %` (right, fixed-width tabular columns).
4. **Consolidation Rows:**
   - Monogram avatar (`#103778` if `>= 75%`, `#E14C4C` if `< 75%`), Student Name + Roll No on left; crisp tabular `Held | P | L | A` counts + bold color-coded `%` on right (`#3CB381` for `>= 75%`, `#E14C4C` for `< 75%`).
   - When `Subject-wise` mode is active, provide a clean horizontally scrollable date-grid sub-view or expandable date breakdown per student.
5. **Footer Note:** Muted `12px` italic/regular caption: `Note: Leave (L) is counted as Present in % calculation.`
6. **Sticky Bottom CTA:** Full-width `#103778` button: **`EXPORT MONTHLY A4 PDF`**.

### Page 4 — Manage Roster & Lists (`Manage`)
1. **Top Utility Right Chip:** `Bulk CSV` (opens paste/CSV modal).
2. **Top Context Tabs:** `Students` (active `#103778` underline) | `Lists` | `Archived` | `College`.
3. **Inline Filter Strip (`Students` tab):** `Sem ▾` | `Class (count) ▾` | inline borderless `Search...` input with magnifying glass icon.
4. **Editable Student Rows:**
   - `#103778` square monogram, Student Name, Roll No, subtle audit line (`Edited by Prof. Das • 10:15 AM`), and minimal right-aligned Edit (pencil) + Soft-Archive (archive box) icon buttons (`40px` touch target).
5. **Sticky Bottom CTA:** Full-width `#103778` button: **`+ ADD NEW STUDENT`** (adapts to `+ ADD ITEM` on the `Lists` tab).

---

## 6. Printable A4 PDF Visual Specification (`pdfmake`)
Clean, ink-light official layout matching the app's crisp navy-and-white identity:
- Pure white A4 page, `12mm` margins, `1.5pt` `#103778` top accent rule.
- Clean institution header: **College Name**, **Department**, bold `#103778` report title (`DAILY ATTENDANCE REGISTER`, `DAILY ABSENTEES STATEMENT`, `MONTHLY CONSOLIDATED ATTENDANCE`), and a crisp 2-row metadata table (`Semester | Class | Subject | Period | Date | Faculty`).
- Minimalist hairline tables (`0.5pt` `#CBD5E1` gridlines), `#103778` header row with white bold text (or light `#EDF2F9` header tint for low-toner printing), subtle `#F8FAFC` zebra rows.
- Semantic status text: `P` (`#2B8A62`), `A` (`#C93636` bold), `L` (`#C27816` bold). Students `< 75%` softly highlighted in `#FDECEC`.
- Footer on every page: `Page X of Y` + timestamp on left, `Faculty Signature` and `HOD / Principal Verification` lines on right.

---

## 7. Strict Anti-Slop Prohibitions
1. NEVER wrap individual student rows in floating shaded cards (`bg-white rounded-xl shadow-md`). Rows MUST sit flat on pure `#FFFFFF` separated by `1px solid #E5E9F0` hairlines.
2. NEVER put heavy grey boxes around top filter dropdowns — keep the borderless inline vertical-hairline dropdown strip.
3. NEVER use gradients, glassmorphism, neon shadows, emojis in titles, or animations longer than `150ms`.
4. NEVER omit tabular monospace formatting (`tabular-nums`) on roll numbers, tallies, or monthly `HELD / P / L / A / %` columns.