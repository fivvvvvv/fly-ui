# Frontend Design — Aesthetic Recipes & Pre-Ship Checklist

## 1. Palette & Surface Recipes by School

| School | Canvas (`--proj-bg`) | Surface (`--proj-surface`) | Ink (`--proj-text`) | Muted | Border | Accent | Radius |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Editorial Swiss** | `#FAF9F6` | `#FFFFFF` | `#141413` | `#64748B` | `#E2E8F0` | `#2563EB` / `#EA580C` | `6–8px` |
| **Warm Paper** | `#F5F1EA` | `#FFFDF9` | `#1C1917` | `#78716C` | `#E5DDD0` | `#9A3412` / `#1F6F54` | `8–12px` |
| **Darkroom** | `#0B0B0E` | `#141519` | `#F4F4F6` | `#9CA3AF` | `#272930` | `#FF5A1F` / `#3B82F6` | `6–10px` |
| **Utilitarian** | `#FFFFFF` | `#F7F7F5` | `#09090B` | `#52525B` | `#D4D4D8` | `#111827` / `#DC2626` | `0–4px` |
| **Mineral SaaS** | `#F4F7F8` | `#FFFFFF` | `#0F172A` | `#64748B` | `#D8E2E7` | `#0D9488` / `#0284C7` | `10–14px` |

Bind active `Project Tokens` (`var(--proj-*)`) so theme changes flow seamlessly into every surface and accent cue.

## 2. Type Scale & Rhythm
- **Landing Hero**: `40–52px`, `tracking-[-0.03em]`, `leading-[1.06]`; **App Title**: `22–26px`, `tracking-[-0.02em]`.
- **Eyebrow**: `11px`, `uppercase`, `tracking-[0.14em]`, `font-semibold`; **Body measure**: `max-w-[65ch]`.
- **Spacing**: Consistent `p-5`/`p-6` card padding and `gap-4`/`gap-5` gutters.

## 3. Ten-Point Pre-Ship Aesthetic & A11y Audit
1. **Aesthetic Commitment**: First viewport (`1280×800`) clearly expresses one of the five schools within 2 seconds.
2. **Zero AI-Slop**: No purple-pink rainbow gradients, no blurry neon orbs, no generic 3-icon-box hero boilerplate, no Lorem ipsum.
3. **Three-Tier Surface Separation**: Clear contrast across Canvas (`--proj-bg`), `1px`-bordered Cards (`--proj-surface`), and one Focal Anchor (dark/accent Hero card or dominant showcase).
4. **60/30/10 Accent Usage**: `var(--proj-accent)` visibly drives primary CTAs, active nav/tabs, charts, progress fills, and `8%–12%` tinted icon badges.
5. **`1280×800` Space Utilization**: Asymmetric multi-column desktop composition, never a narrow centered strip.
6. **Typographic Tension & `tabular-nums`**: Strong scale contrast plus `tabular-nums` on every number, currency, and metric.
7. **Bespoke Inline SVG**: Charts and visual accents use responsive `<svg viewBox="...">` with gridlines, gradients, labels, and hover states—zero external URLs.
8. **Real Interactive Closure**: Filters, timeframe toggles, search, and add/create modals mutate real React state and refresh charts live.
9. **WCAG Contrast & Focus Rings**: Body `>= 4.5:1` (`>= 7:1` AAA), UI/large text `>= 3:1`, visible `:focus-visible` outlines.
10. **Responsive Zero-Overflow**: Clean flow at `1280px`, `768px`, and `390px` with `>= 44px` mobile hit targets.
