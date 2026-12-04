---
name: SuperDesign
description: Repo-context aware multi-variant Canvas Stage exploration, design-system extraction, and production component synthesis.
triggers:
  - superdesign
  - variant
  - repo context
  - design system
  - component
version: 1.0.0
license: MIT
metadata:
  upstream: https://github.com/superdesigndev/superdesign
  category: multi-variant-synthesis
---

# SuperDesign

Explore 1 to 3 parallel **Artboard** / **Variant** directions on the **Canvas Stage** while staying grounded in the active `Project Tokens` and optional mounted codebase context.

## Workflow

1. **Context Inspection**: When mounted to an existing repository, inspect existing CSS variables, Tailwind config, and layout primitives before proposing new surfaces.
2. **Design System Mapping**: Synthesize or update `.superdesign/design-system.md` mapped into `.fly-ui/tokens.json`.
3. **Parallel Variants**: Generate distinct structural **Variant** explorations (e.g., light editorial primary + darkroom telemetry contrast) rather than cosmetic color swaps.
4. **Component Craft**: Keep markup semantic, self-contained, and free of placeholder URLs or ungrounded external assets.
