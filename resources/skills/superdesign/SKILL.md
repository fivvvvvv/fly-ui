---
name: SuperDesign
description: Repo-context aware desktop-first product & workbench synthesis, three-tier surface craft, inline SVG data visualization, and structurally distinct multi-variant exploration.
triggers:
  - superdesign
  - variant
  - repo context
  - design system
  - component
  - dashboard
  - workbench
  - app
version: 1.1.0
license: MIT
metadata:
  upstream: https://github.com/superdesigndev/superdesign
  category: multi-variant-synthesis
---

# SuperDesign — Production Product & Workbench Craft

Build shipped-product-grade web applications and multi-**Variant** explorations on the **Canvas Stage**. Every **Artboard** must look and operate like a flagship studio product (Linear, Stripe, Wise, Cron, Raycast, Notion caliber)—never a bland wireframe, narrow single-column feed, or dead static mockup.

## 1. Desktop-First Spatial Architecture (`1280×800` Primary Viewport)

Treat **`1280×800` desktop** as the primary Artboard canvas, scaling cleanly to `768px` tablet and `390px` mobile with zero horizontal overflow.

- **Hard Anti-Pattern**: Never collapse a desktop app into a narrow centered strip (`max-w-lg`) or a bare vertical stack of forms. Exploit the full `1280px` width with deliberate architectural zones.
- **Select One Production Desktop Topology**:
  1. **Left Sidebar Workbench + 12-Col Asymmetric Canvas** *(personal finance/budgeting, SaaS dashboards, CRM, operations, productivity)*:
     - **Left Navigation Rail (`220–248px` on `lg+`)**: Brand emblem + title, grouped navigation with unmistakable active state (`color-mix` tinted pill + left accent bar), and a bottom anchored status widget (monthly budget ring, net-worth summary, or workspace quota).
     - **Top Command Header (`h-16`)**: Section eyebrow (`11px uppercase tracking-widest`) + page heading (`22–26px tracking-tight`) on the left; timeframe segmented toggle (Monthly / Quarterly / Yearly), compact search, and vivid primary CTA (`bg-[var(--proj-accent)] text-white`) on the right.
     - **KPI Metric Strip (`xl:grid-cols-4 gap-4`)**: 4 crisp cards with `tabular-nums` figures, tinted icon trays, and delta pills (`+12.4%`). Style **one Hero Focal KPI Card** in high-contrast dark charcoal (`#14171C`) or rich brand accent (`var(--proj-accent)`) to anchor visual gravity immediately.
     - **12-Column Main Split (`xl:grid-cols-12 gap-5`)**: Left **8 columns** (`xl:col-span-8`) for an interactive inline SVG trend/bar chart above a filterable record/transaction table; right **4 columns** (`xl:col-span-4`) for a category SVG donut chart + budget progress meters + quick action/goals rail.
  2. **Top Command Bar + Multi-Column Bento Studio** *(AI workspaces, analytics hubs, creator tools, IoT)*: Slim full-bleed top bar + asymmetric 12-column Bento grid mixing wide chart panels (`col-span-8`), telemetry rails (`col-span-4`), and interactive control tiles.
  3. **Editorial Split / Master-Detail Workspace** *(commerce showrooms, calendars, document hubs, travel)*: Asymmetric `5:7` or `4:8` split with crisp `1px` hairline dividers and a sticky interactive detail or cart rail.

## 2. Three-Tier Surface Materiality & 60/30/10 Color Discipline

Eliminate flat all-white monochrome screens with three distinct visual tiers:
- **Tier 1 — Canvas Backdrop (`var(--proj-bg)`)**: Soft low-chroma ground (warm alabaster `#FAF9F6`, cool mist `#F4F6F8`, or matte darkroom `#0B0C0F`). Never flood the viewport in raw `#FFFFFF`.
- **Tier 2 — Elevated Card Surface (`var(--proj-surface)`)**: Structured panels with `1px solid var(--proj-border)`, `var(--proj-radius-lg)` corners, `p-5`/`p-6` padding, and subtle `var(--proj-shadow-card)`.
- **Tier 3 — Focal Anchor & Brand Accent (`var(--proj-accent)`)**: Follow **60/30/10**—60% calm backdrop, 30% bordered surfaces, 10% vivid brand accent driving primary CTAs, active nav/tabs, active chart series/bars, progress fills, and focus rings. Derive soft `8%–12%` tints via `color-mix(in srgb, var(--proj-accent) 10%, transparent)` for icon trays and active pills.

## 3. Mandatory Project Tokens Deep Consumption

Bind styles directly to injected `Project Tokens` CSS variables (`--proj-accent`, `--proj-bg`, `--proj-surface`, `--proj-text`, `--proj-muted`, `--proj-border`, `--proj-radius`, `--proj-radius-sm`, `--proj-radius-lg`, `--proj-font`, `--proj-font-heading`, `--proj-shadow-card`) via Tailwind arbitrary utilities (`bg-[var(--proj-bg)]`, `border-[var(--proj-border)]`, `bg-[var(--proj-accent)]`) and `color-mix(...)`.

## 4. Bespoke Responsive Inline SVG Data Visualization Craft

For finance, budgeting, analytics, SaaS telemetry, or tracking domains, **never fake charts with plain text or crude thin bars**. Craft responsive inline `<svg viewBox="...">` visualizations:
- **Smooth Gradient Area / Trend Chart**: `<defs><linearGradient>` vertical area fade (`var(--proj-accent)` `0.22` → `0.01`), 4 horizontal dashed grid baselines (`strokeDasharray="3 4"`), axis labels (`11px`), crisp `2.5px` stroke, and interactive hover/click active node readout.
- **Rounded Comparison Bar Chart**: Top-rounded bars (`rx="5"`), muted baseline bars vs `var(--proj-accent)` active bar, clickable bar inspection with `tabular-nums`.
- **Category Donut Ring**: Multi-segment SVG arcs (`transform="rotate(-90 90 90)"`) with bold centered `tabular-nums` KPI total and interactive category legend.

## 5. Authentic Domain Content & Complete Interactive Closure

- **Language & Density**: Match the prompt language naturally with **6–8 realistic records** (tinted `lucide-react` category badges, real titles/timestamps, category pills, right-aligned `tabular-nums` values). Zero `Lorem ipsum` or stubs.
- **Working React State Loop**: Timeframe/view toggles recalculate KPIs and SVG charts; category pills + search filter rows with empty-state reset; primary CTA opens a controlled modal/drawer that **appends real new entries into React state**, immediately refreshing balances, budget progress, and charts.

## 6. Parallel Variants & Engineering Hygiene

- Differentiate multiple **Variants** by topology, light/dark polarity, or analytical density—never mere color swaps. Respect mounted repository tokens when attached.
- Import ONLY `react`, `react-dom`, and real `lucide-react` icons (`strokeWidth={1.75}`). Zero external CDN/image URLs, zero manual `data-fly-loc`, strict `tsc --noEmit`.
