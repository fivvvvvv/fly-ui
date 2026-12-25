# SuperDesign Component & Craft Reference Guide

Concrete measurements for `1280×800` desktop, `768px` tablet, and `390px` mobile polish.

## 1. Desktop Spatial Proportions (`1280×800`)
- **Shell**: `min-h-screen bg-[var(--proj-bg)] text-[var(--proj-text)]`.
- **Sidebar (`lg+`)**: `w-60 shrink-0 border-r border-[var(--proj-border)] bg-[var(--proj-surface)]`; collapses cleanly below `lg`.
- **Top Bar**: `h-16 px-6 border-b border-[var(--proj-border)]` keeping title, timeframe toggle, search, and primary CTA on a non-wrapping row (`whitespace-nowrap shrink-0`).
- **Grid**: KPI strip `grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4`; main split `grid-cols-1 xl:grid-cols-12 gap-5` (`xl:col-span-8` chart + table | `xl:col-span-4` donut + budget/quick-action rail).

## 2. Typography & Card Patterns
- **Eyebrow**: `text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--proj-muted)]`.
- **Page Title**: `text-2xl font-semibold tracking-tight`.
- **Hero KPI / Standard KPI**: `text-3xl font-bold tabular-nums` / `text-2xl font-semibold tabular-nums`.
- **Standard Card**: `rounded-[var(--proj-radius-lg)] bg-[var(--proj-surface)] border border-[var(--proj-border)] p-5 shadow-[var(--proj-shadow-card)]`.
- **Hero Anchor Card (1 per KPI row)**: High-contrast dark charcoal (`bg-[#14171C] text-[#F8FAFC] border-[#262B35]`) with accent badge, or rich `bg-[var(--proj-accent)] text-white` surface.
- **Tinted Icon Tray**: `w-9 h-9 rounded-[var(--proj-radius-sm)] flex items-center justify-center shrink-0` with `style={{ backgroundColor: 'color-mix(in srgb, var(--proj-accent) 11%, transparent)', color: 'var(--proj-accent)' }}` and `w-4 h-4` Lucide icon (`strokeWidth={1.75}`).

## 3. Inline SVG Chart & List/Modal Blueprint
- **Area/Bar SVG (`viewBox="0 0 640 220"`)**: 4 dashed horizontal gridlines (`stroke="var(--proj-border)" strokeDasharray="3 4"`), `<linearGradient>` fill (`0.22` → `0.01`), `strokeWidth="2.5"` curve in `var(--proj-accent)`, React `activeIndex` state for hover/click highlight ring & live value badge.
- **Donut SVG (`viewBox="0 0 180 180"`)**: Stacked `<circle>` arcs rotated `-90deg`, bold centered `tabular-nums` total, interactive legend filtering rows.
- **Record Rows**: `py-3 px-4 flex items-center justify-between gap-4 border-b border-[var(--proj-border)]` — `[36px tinted icon]` + `[title + date/meta]` + `[category pill]` + `[right-aligned tabular-nums amount]`.
- **Add/Create Modal**: `bg-black/40 backdrop-blur-[2px]` overlay, `bg-[var(--proj-surface)] rounded-[var(--proj-radius-lg)] shadow-[var(--proj-shadow-elevated)] p-6 max-w-md w-full`, controlled fields, validation, Escape close, instant state mutation.
