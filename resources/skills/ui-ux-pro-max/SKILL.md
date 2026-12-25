---
name: ui-ux-pro-max
description: BM25 knowledge-driven design system intelligence synthesizing domain-matched color palettes, typography pairings, 1280×800 desktop layout styles, and UX craft guidelines into production React Artboards.
triggers:
  - design system
  - palette
  - typography
  - ui ux
  - landing page
  - dashboard
  - budget
  - workbench
version: 1.1.0
license: MIT
metadata:
  upstream: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
  category: design-system
---

# UI/UX Pro Max — BM25 Knowledge-Driven Design System Pipeline

Turn curated BM25 design intelligence (`data/palettes.csv`, `data/styles.csv`, `data/typography.csv`, `data/ux-guidelines.csv`) into a cohesive, domain-authentic design system and implement it **1:1 inside `1280×800` desktop-first React + Tailwind Artboards**.

## 1. Stage 1 — BM25 Knowledge Retrieval & System Synthesis

Fly-UI automatically runs zero-latency BM25 pre-retrieval across all four CSV dimensions for the user's prompt (and you may call `search_skill_knowledge` for additional domain queries):

1. **Industry Color Palette (`data/palettes.csv`)**:
   - Select the palette whose industry, mood, and Hex system authentically fit the prompt—e.g. *Warm Ledger Sage* (`#1F6F54` on `#F7F5F0`) for personal budgeting, *Obsidian AI Studio* (`#3B82F6` on `#0D1017`) for AI agent workbenches, or *Espresso Roastery* (`#8B4513` on `#F6F1EB`) for specialty coffee brands.
   - Commit exact `#RRGGBB` `accent` and `paletteName` in the Design Brief rather than falling back to generic defaults.
2. **Desktop Spatial Topology (`data/styles.csv`)**:
   - Pick a concrete **`1280×800` desktop layout blueprint** (e.g. *Sidebar + 12-Col Finance Cockpit*, *Three-Pane AI Studio Workbench*, *Asymmetric Magazine Showroom*, *Structured Bento Dashboard*) and adopt its explicit `surface_rules` and `anti_patterns`.
3. **Typography Pairing (`data/typography.csv`)**:
   - Match heading, body, and mono font stacks plus scale ratio to the domain (tabular clarity for financial/BI ledgers, expressive serif + clean sans for coffee/editorial brands, geometric sans + mono for AI workspaces).
4. **UX & Craft Guidelines (`data/ux-guidelines.csv`)**:
   - Select high-impact craft rules covering three-tier surface materiality, 60/30/10 brand accent usage, inline SVG data visualization, `tabular-nums`, WCAG AA contrast, and complete interactive state loops.

**Mandatory Stage 1 Brief Output**:
- Write a concrete, multi-section `summary` & `summaryEn` specifying the exact `1280×800` desktop topology, Hero focal anchor, inline SVG charts, and interactive flows.
- Populate `knowledgeNotes` with **3–6 actionable rules referencing retrieved IDs** (e.g., `pal-warm-ledger-sage: #1F6F54 accent on #F7F5F0 canvas`, `sty-sidebar-finance-cockpit: 232px sidebar + 4 KPI cards + 8:4 chart/budget split`, `ux-inline-svg-charts: gradient area trend + category donut`).

## 2. Stage 2 — 1:1 Implementation into `1280×800` React + Tailwind Artboards

Translate every decision from the Design Brief and `MASTER.md` blueprint into working, studio-grade code:

- **Desktop-First `1280×800` Spatial Architecture**:
  - Fill the full `1280px` desktop Artboard with the selected multi-column topology (left sidebar `220–248px` + top command header + 4-card KPI strip + `8:4` or `7:5` asymmetric workspace, three-pane AI studio, or `5:7` editorial split).
  - Never collapse desktop apps into a narrow single-column feed. Adapt responsively to `768px` tablet and `390px` mobile with zero horizontal overflow and `>= 44px` touch hit areas.
- **Three-Tier Surface Materiality & 60/30/10 Accent Fidelity**:
  - Bind **Tier 1 Canvas (`var(--proj-bg)`)**, **Tier 2 Bordered Cards (`var(--proj-surface)` + `1px solid var(--proj-border)` + `var(--proj-shadow-card)`)**, and **Tier 3 Focal Anchor (`#14171C` dark or `var(--proj-accent)` Hero card)** across the layout.
  - Ensure `var(--proj-accent)` visibly anchors primary CTAs, active nav pills/bars, active SVG chart curves/bars, progress meters, and `color-mix(in srgb, var(--proj-accent) 10%, transparent)` icon trays—never ship flat pure-white monochrome wireframes.
- **Hand-Crafted Responsive Inline SVG Data Visualization**:
  - Whenever numbers, trends, budgets, analytics, or category shares exist, author crisp inline `<svg viewBox="...">` charts: smooth `<linearGradient>` area curves, rounded comparison bar charts, or center-KPI donut rings with dashed gridlines, axis ticks, `tabular-nums`, and hover/click active readouts.
- **Authentic Content & Real Interactive State Closure**:
  - Populate **6–8 realistic domain items** in the prompt's language (tinted `lucide-react` category badges, realistic titles/timestamps, category pills, right-aligned `tabular-nums` values).
  - Wire every control to live React `useState` / `useMemo`: timeframe toggles dynamically update KPIs & SVG charts; category pills + search filter rows with empty-state reset; primary add/create modal genuinely appends new records into state and recalculates totals & charts immediately.
- **Parallel Variants & Engineering Discipline**:
  - Differentiate multiple **Variants** by structural topology, light/dark polarity, or analytical density rather than swapping one accent color.
  - Import ONLY `react`, `react-dom`, and real exported `lucide-react` icons; enforce strict `tsc --noEmit`; emit zero external CDN/image URLs and zero manual `data-fly-loc`.
