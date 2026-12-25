---
name: Frontend Design
description: High-craft aesthetic commitment across five distinctive visual schools, strict anti-AI-slop discipline, editorial typographic tension, and verified WCAG accessibility craft.
triggers:
  - frontend
  - aesthetic
  - editorial
  - brutalist
  - anti-slop
  - a11y
  - landing
  - visual craft
version: 1.1.0
license: Apache-2.0
metadata:
  upstream: https://github.com/anthropics/skills
  category: aesthetic-craft
---

# Frontend Design — High-Craft Aesthetic & Anti-AI-Slop Discipline

Commit decisively to a bold, art-directed aesthetic school before writing the first line of JSX or CSS. Every **Artboard** must look like bespoke craft from an acclaimed design studio—with sharp typographic tension, deliberate spatial rhythm, authentic color discipline, and zero generic AI boilerplate.

## 1. Five Distinctive Aesthetic Schools (Commit to One Recipe)

Choose the visual school that best aligns with the domain and `aestheticPosture`, then execute every color, corner radius, border weight, and typographic proportion consistently:

1. **Editorial Swiss Grid** *(publishing, design flagships, SaaS studios, financial journals, portfolios)*:
   - Crisp paper canvas (`#FAF9F6` / `#F8F9FA`) structured by explicit `1px` architectural hairline rules (`--proj-border`) and disciplined baseline alignment.
   - Asymmetric `12-column` layouts (`5:7` editorial hero or `8:4` analytical canvas), oversized `tracking-tight` headlines paired with `11px uppercase tracking-[0.14em]` eyebrows and `01 / 02 / 03` index markers.
   - Generous intentional negative space anchored by a single sharp accent (cobalt `#2563EB` or vermilion `#EA580C`) and crisp `6–8px` radii.
2. **Tactile Warm Paper** *(specialty coffee, personal finance journals, architecture, boutique hotels, lifestyle brands)*:
   - Unbleached linen/paper ground (`#F5F1EA` / `#F7F5F0`), warm ivory cards (`#FFFDF9`), delicate stone hairlines (`#E5DDD0`), deep espresso/charcoal ink (`#1C1917`), and organic earth accents (terracotta `#9A3412`, forest sage `#1F6F54`, roasted amber `#8B4513`).
   - Pair high-contrast editorial serif display titles with clean humanist sans body copy, quiet elevation, and restrained custom SVG emblem/linework.
3. **Precision Hardware Darkroom** *(audio workstations, AI agent studios, developer consoles, trading/telemetry decks)*:
   - Matte obsidian ground (`#0B0B0E`), recessed dark panels (`#141519` / `#1A1C22`), `1px` crisp specular borders (`#272930`), tactile status LED dots, and calibrated instrument accents (signal orange `#FF5A1F`, electric cobalt `#3B82F6`, studio emerald `#10B981`).
   - Monospaced `tabular-nums` telemetry readouts, calibrated SVG meters/waveforms/sparklines, and machined matte finish—zero fuzzy neon glow.
4. **High-Contrast Utilitarian** *(creative agencies, technical utilities, launch microsites, high-clarity index apps)*:
   - Stark foreground/background contrast, tight `0–4px` architectural corners, explicit `1px–1.5px` structural rules, bold oversized display typography, dense scannable indices, and a single unapologetic signal accent.
5. **Soft Mineral SaaS** *(modern productivity, personal wealth, healthcare, collaborative workspaces)*:
   - Cool mineral mist ground (`#F4F7F8`), crisp white cards (`#FFFFFF`), refined `1px` cool borders (`#D8E2E7`), calm mineral accents (teal `#0D9488`, slate blue `#0284C7`, botanical green `#059669`), soft `8%–12%` accent-tinted icon trays, and whisper-quiet shadows.

## 2. Typographic Tension, Offline Native Font Stacks & Tactile Craft

- **Expressive Offline-Ready Font Stacks (Zero CDN Dependency)**: Pair distinctive native desktop typefaces so typography immediately departs from generic defaults even 100% offline:
  - *Editorial / Luxury / Architecture*: `"Didot", "Baskerville", "Georgia", "Songti SC", "STSong", serif` for dramatic Display headlines paired with `"Avenir Next", "PingFang SC", sans-serif` body.
  - *Precision Hardware / Audio / Terminal*: `"SF Mono", "Menlo", "JetBrains Mono", "Consolas", monospace` for calibrated telemetry, BPM/Hz readouts, step labels, and chassis silk-screen print paired with `"Avenir Next", "Inter", "PingFang SC", sans-serif`.
  - *Swiss Poster / Brutalist*: `"Futura", "Avenir Next", "Helvetica Neue", "PingFang SC", sans-serif` with oversized tight display headings (`48–84px`, `leading-[0.94]`, `tracking-[-0.04em]`).
- **Tactile Surface Materiality**: Build physical presence through machined recessed darkroom decks (`box-shadow: inset 0 1px 0 rgba(255,255,255,0.06), inset 0 2px 10px rgba(0,0,0,0.45)`), calibrated rotary SVG knob tick rings, glowing status LEDs, backlit step-sequencer pads with press-depth highlights, architectural `1px` grid seams, or fine inline SVG `<feTurbulence>` archival paper grain—never flat unstyled white divs.
- **Unmistakable Hierarchy**: Establish commanding contrast between Display / Page Titles (`42–72px` flagship/editorial hero or `24–32px` instrument header, `tracking-[-0.03em]`, `leading-[1.02]`), Section Headings (`15–18px`), and Body Copy (`13.5–15px`, readable measure `55–72ch`).
- **Editorial Eyebrows & Indices**: Introduce key sections with crisp uppercase eyebrows (`10–11px`, `tracking-[0.16em]`, `font-semibold`, `var(--proj-muted)`) and numbered coordinates (`01`, `02`, `03` or `CH-A`, `OSC-1`).
- **Tabular Numeric Alignment**: Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) to every KPI figure, BPM/Hz readout, currency value, date, percentage, table column, and chart tick to eliminate horizontal jitter.

## 3. Spatial Tension & `1280×800` Desktop Composition

- **Design for the Full `1280×800` Artboard**: Populate the desktop viewport purposefully with asymmetric spatial structure—such as a `224–244px` sidebar rail + `8:4` interactive dashboard, or a `5:7` split editorial hero pairing dramatic display typography with a live interactive showcase/instrument—while scaling cleanly to `768px` tablet and `390px` mobile with zero horizontal overflow.
- **Anchor the Eye Deliberately**: Every screen needs one unmistakable focal centerpiece (a dark charcoal or brand-accent Hero KPI card, an interactive bespoke SVG chart/instrument, or an asymmetric showcase panel) instead of flat grids of identical low-contrast boxes.
- **Three-Tier Surface Separation**:
  - Tier 1: Soft canvas backdrop (`var(--proj-bg)`), never harsh unlayered pure `#FFFFFF`.
  - Tier 2: Crisp bordered panels (`var(--proj-surface)` + `1px solid var(--proj-border)` + `var(--proj-shadow-card)`).
  - Tier 3: Brand accent (`var(--proj-accent)`) visibly driving primary CTAs, active nav/tab bars, chart focus highlights, and soft `color-mix(in srgb, var(--proj-accent) 10%, transparent)` icon trays & badges.

## 4. Strict Anti-AI-Slop Blacklist (Do vs. Don't)

- **DON'T** emit purple-pink / cyan-magenta rainbow gradients (`from-purple-500 via-pink-500 to-indigo-500`). **DO** use a calm neutral canvas + one crisp domain-grounded accent with subtle `8%–12%` tints.
- **DON'T** add meaningless blurred floating neon orbs, decorative blobs, or unreadable glassmorphism overlays. **DO** use architectural `1px` hairline grid dividers, tactile surface contrast, and deliberate whitespace.
- **DON'T** ship the cliché "centered headline + 2 buttons + 3 identical centered icon cards" template. **DO** design asymmetric split compositions, interactive preview consoles, or structured Bento matrices.
- **DON'T** render flat white monochrome wireframes or fake placeholder copy (`Lorem ipsum`, `Feature 1`). **DO** populate 6–8 authentic, language-matched domain items with real amounts, dates, and tags.
- **DON'T** leave buttons, filters, or forms non-functional. **DO** wire real React `useState`/`useMemo` loops (view/timeframe switching, filtering, live search, working add/create modal updating state immediately).

## 5. Inline SVG Visual Craft & WCAG Accessibility Baseline

- **Hand-Crafted Inline SVG Graphics & Data Visualization**: Whenever metrics, trends, budgets, or ratios appear, author responsive `<svg viewBox="...">` visualizations (gradient area curves, rounded grouped bars, center-KPI donut rings with dashed gridlines, ticks, and hover readouts) or bespoke geometric emblems—zero external image URLs or CDNs.
- **Verified Accessibility & Contrast**:
  - Enforce `>= 4.5:1` body text contrast (`>= 7:1` when `contrastBaseline === "aaa"`) and `>= 3:1` large display/UI/chart contrast on both light and dark themes.
  - Keep unmistakable `:focus-visible` outlines (`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--proj-accent)]`) on every interactive element, plus `>= 44px` touch targets on mobile.
- **Technical Hygiene**: Import ONLY `react`, `react-dom`, and real `lucide-react` exports; pass strict `tsc --noEmit`; emit zero external URLs and zero manual `data-fly-loc`.
