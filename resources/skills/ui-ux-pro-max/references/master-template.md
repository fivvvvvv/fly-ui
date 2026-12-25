# UI/UX Pro Max — MASTER Design System Synthesis & Mapping Template

Synthesize retrieved BM25 records into this exact blueprint inside Stage 1 `Design Brief` (`summary` + `knowledgeNotes`) and enforce 1:1 implementation in Stage 2.

## 1. Design System Blueprint (`MASTER.md` Structure)

- **Project & Domain**: `<product name, target industry, language>`
- **Selected Palette (`palettes.csv`)**: `<id> — <name>`
  - `--proj-accent`: `<#RRGGBB>` (Primary CTA, active nav indicator, active chart series, progress bar)
  - `--proj-bg`: `<#RRGGBB>` (Tier 1 soft backdrop — never raw flat white across entire screen)
  - `--proj-surface`: `<#RRGGBB>` (Tier 2 card surface with `1px solid var(--proj-border)`)
  - `--proj-text` / `--proj-muted` / `--proj-border`: Verified `>= 4.5:1` body contrast
  - Accent Tints: `color-mix(in srgb, var(--proj-accent) 10%, transparent)` for icon trays & active chips
- **Spatial Topology (`styles.csv`, Target `1280×800`)**: `<id> — <style_name>`
  - Shell structure (e.g. `232px` left sidebar + `64px` top bar + `12-col` asymmetric workspace)
  - Focal Anchor (e.g. 1 high-contrast dark charcoal or accent Hero KPI card in the 4-card top strip)
  - Primary / Secondary Split (`8:4` or `7:5` grid on `xl`, collapsing cleanly on `768px` / `390px`)
- **Typography Scale (`typography.csv`)**: `<id> — <pairing>`
  - Heading Stack (`--proj-font-heading`), Body Stack (`--proj-font`), Mono / Numeric alignment (`tabular-nums`)
  - Eyebrow (`11px uppercase tracking-widest`), Page Title (`24–28px tracking-tight`), Hero KPI (`30–34px bold tabular-nums`), Body (`13–14px`)
- **Data Visualization & Interactive Closure (`ux-guidelines.csv`)**:
  - Responsive inline `<svg viewBox="...">` charts with `<defs><linearGradient>` fills, dashed gridlines, axis ticks, and hover/click active readouts
  - At least 6–8 realistic domain rows with `lucide-react` icons in `36px` tinted badges
  - Live interactive controls: timeframe switcher updating KPIs & SVG charts, category filters + search with empty-state reset, and working create/add modal mutating React state immediately

## 2. Anti-Pattern & Quality Gate

- Reject washed-out pure-white wireframes, unused brand accents, generic purple-pink gradients, narrow single-column desktop layouts, static dummy buttons, and external image/CDN URLs.
- Preserve keyboard `:focus-visible` rings, `>= 44px` mobile hit areas, zero horizontal overflow, and strict `tsc --noEmit` hygiene.
