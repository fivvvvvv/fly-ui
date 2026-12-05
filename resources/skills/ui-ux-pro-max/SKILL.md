---
name: ui-ux-pro-max
description: Design system intelligence with curated color palettes, typography pairings, UI style patterns, and UX accessibility guidelines backed by BM25 search.
triggers:
  - design system
  - palette
  - typography
  - ui ux
  - landing page
  - dashboard
version: 1.0.0
license: MIT
metadata:
  upstream: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
  category: design-system
---

# UI/UX Pro Max

Use this Design Skill to synthesize domain-appropriate visual systems before generating UI source code.

## Workflow

1. **Knowledge Retrieval**: Query the bundled CSV design databases (`data/palettes.csv`, `data/typography.csv`, `data/styles.csv`, `data/ux-guidelines.csv`) using BM25 search (via built-in TypeScript BM25 engine or sandboxed script).
2. **Design System Synthesis**: Produce `design-system/MASTER.md` defining color tokens, font pairings, spacing rhythm, elevation, and anti-AI-slop rules.
3. **Artboard Implementation**: Apply `Project Tokens` consistently across generated HTML/CSS/React Artboards while honoring WCAG AA contrast (`>= 4.5:1`), `tabular-nums` for numeric telemetry, and responsive breakpoints.
4. **Refinement**: Keep interactive targets `>= 44px` on touch viewports and avoid generic purple/indigo boilerplate gradients.
