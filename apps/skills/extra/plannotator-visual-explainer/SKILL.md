---
name: plannotator-visual-explainer
description: >
  Generate interactive visualizations with Plannotator theming: inline ```html widgets inside
  Unified Planner Markdown plans (default for implementation plans and architecture
  explanations) or standalone self-contained HTML deliverables (PR explainers, slide decks,
  standalone diagrams). Plans and PR explainers follow Plannotator's prescriptive approach;
  all other standalone visual content delegates to nicobailon/visual-explainer.
---

# Plannotator Visual Explainer

Four paths depending on content type and review surface. Each has its own references and structure.

## Route by content type

**Implementation plan, design doc, proposal, or technical/architecture explanation in the Unified Planner (default)** → Follow the [Inline Plan Widget path](#inline-plan-widget-path-default-for-planner-markdown-plans). Keep a single living Markdown plan with 2–4 inline interactive ```` ```html ```` widgets so `ChapterScrubber`, round history, and `:::question` blocks stay intact.

**Standalone HTML plan or single-view spec outside the Unified Planner** → Follow the [Plan path](#plan-path). Read `references/design-system.md` and `references/svg-patterns.md`. Prescriptive structure.

**PR explainer, diff review, or code change walkthrough** → Follow the [PR path](#pr-path). Read `references/design-system.md` and `references/pr-components.md`. Prescriptive structure.

**Everything else standalone** (standalone architecture diagrams, data tables, slide decks, project recaps, general visual explanations outside the Planner) → Follow the [Visual explainer path](#visual-explainer-path). Delegates to nicobailon/visual-explainer with Plannotator theme tokens.

## Delivery

Always deliver via Plannotator's annotation UI. Do NOT use `open` or `xdg-open`.

For any deliverable that uses Mermaid, render every diagram with Mermaid 12 in both the light
and dark palettes before opening the annotation UI. Rendering is a hard gate: an exception,
empty SVG, or error output such as `aria-roledescription="error"` or `Syntax error in text`
means the explainer is not deliverable. Fix the diagram or theme configuration and rerun both
palettes until every SVG passes.

For zoomable diagram shells, additionally zoom to the maximum and pan to all extremes in both palettes before delivering: the figure caption must stay fully legible throughout (see `references/diagram-shell.md`).

**Unified Planner Markdown plans & technical explanations (default):**
Keep one living `.md` file with inline ```` ```html ```` widgets and deliver it through the Unified Planner (the host's plan-exit hook, or):
```bash
plannotator annotate <plan.md> --gate --json
```

**Standalone `.html` deliverables only** (independent single-view artifacts outside the Unified Planner workflow — e.g. standalone PR explainers, slide decks, or standalone visual explainers):

- **Standalone plans/proposals** (user should approve/deny):
  ```bash
  plannotator annotate <file> --render-html --gate
  ```
- **Everything else standalone** (informational):
  ```bash
  plannotator annotate <file> --render-html
  ```

---

## Inline Plan Widget path (default for Planner Markdown plans)

Default path for implementation plans, design docs, feature specs, migration guides, proposals, and architecture explanations reviewed in the Unified Planner.

Instead of pushing ephemeral standalone `.html` files outside the Planner, maintain **one living Markdown document** containing **2–4 focused interactive ```` ```html ```` widgets inline**. This keeps `ChapterScrubber` navigation, round-by-round history, inline pencil annotations, and `:::question` decision blocks working together in one review surface.

### Rules for inline widgets

- **Transparent, frameless embed:** Set `html, body { margin: 0; background: transparent; }`. Omit `<header>` banners, outer page cards, and oversized page padding so the widget blends directly into the Markdown flow.
- **Semantic theme tokens only (`EMBED_THEME_TOKENS`):** Style exclusively with the CSS variables forwarded by the host (`--background`, `--foreground`, `--card`, `--popover`, `--muted`, `--muted-foreground`, `--primary`, `--primary-foreground`, `--secondary`, `--secondary-foreground`, `--accent`, `--border`, `--ring`, `--code-bg`, `--font-sans`, `--font-mono`, `--radius`, plus matching `-foreground` or status/chart tokens when needed). Never hardcode palette colors that break dark, light, or monochrome themes.
- **Monochrome legibility for Papel Puro:** Encode states through **shape, border style (solid vs. dashed), explicit badges/labels, typography weight, or high-contrast surface inversion** (`--primary` / `--primary-foreground`). Never rely on red vs. green color alone.
- **Prefer ```` ```html ```` with inline `<svg>` over ```` ```svg ````:** Use a ```` ```html ```` fence containing an inline `<svg>` whenever a diagram needs host theme token inheritance or click/hover interactivity. Use raw ```` ```svg ```` only for purely static graphics that need neither theme variables nor scripts.
- **Height budget (`clipPx: 960`):** Design each inline widget to fit comfortably within the Planner's `clipPx: 960` threshold — ideally **`260–520px`** tall so the entire widget renders immediately without "Show more" clipping. Keep each fence well below the 512 KB embed cap.

### Four interactive understanding patterns

Choose 2–4 patterns that best clarify the plan:

1. **Clickable architecture with inspector** — An inline `<svg>` or layered component diagram where clicking a node updates a detail panel with its role, interfaces/contracts, and exact files touched.
2. **TODAY vs. NEW comparator** — A toggle or side-by-side comparison contrasting current behavior/architecture against the proposed change, distinguishing states with border style, badges, and contrast rather than hue alone.
3. **Step-by-step walkthrough / state flow** — Interactive Prev/Next buttons or stage selectors that walk through a lifecycle, request path, or state transition while highlighting the active node and payload.
4. **Concept cards & quick check** — Expandable concept cards or a lightweight client-side self-check to reinforce mental models. Keep a strict boundary: interactive state inside a ```` ```html ```` widget is client-side study/exploration only; any binding decision that must return to the agent belongs in a `:::question` block in the surrounding Markdown.

---

## Plan path

For standalone single-view HTML plans, design docs, or proposals delivered **outside** the Unified Planner workflow (`plannotator annotate <file> --render-html --gate`). When working inside the Unified Planner, use the [Inline Plan Widget path](#inline-plan-widget-path-default-for-planner-markdown-plans) above instead.

**Before generating, read:**
1. `references/design-system.md` — Plannotator theme tokens, typography, component patterns
2. `references/svg-patterns.md` — inline SVG building blocks for architecture diagrams, flowcharts, data flow

**Document structure (in order, pick what fits):**

1. **Header** — eyebrow label (mono, uppercase), title (serif, large), prompt box (the original brief)
2. **Summary strip** — 3-5 stat cards showing key numbers at a glance (components, endpoints, tables, etc.)
3. **Milestones / timeline** — vertical timeline showing phases without time estimates. Phases show sequence and dependencies, not duration.
4. **Architecture / data flow** — inline SVG diagram. Use for 3+ interacting components. Highlighted boxes for new components, dashed arrows for async paths.
5. **Mockups** — build UI mockups in HTML/CSS directly, not as descriptions
6. **Key code** — dark-theme code blocks with syntax highlighting. Only architecturally significant interfaces/schemas — not every function.
7. **Risks & mitigations** — table with severity badges (HIGH/MED/LOW)
8. **Open questions** — callout cards with decision owner ("Decide with: backend team")

Not every plan needs every section. Skip what doesn't serve the content. Never include time estimates, boilerplate sections, or exhaustive file lists.

**Adapt to the task:** Backend → lead with data flow. Frontend → lead with mockups. Refactoring → lead with before/after diagrams. Infrastructure → lead with architecture.

**Quality bar:** The plan answers "what, why, and how" within 30 seconds of reading. Whitespace is a feature — one idea per viewport.

---

## PR path

For PR walkthroughs, diff reviews, code change explainers, and reviewer guides.

**Before generating, read:**
1. `references/design-system.md` — Plannotator theme tokens, typography, component patterns
2. `references/pr-components.md` — diff rendering, review comment bubbles, risk chips, file cards, before/after panels

**Document structure (in order, pick what fits):**

1. **Header** — PR title, meta strip (file count, +/- lines, branch, author)
2. **TL;DR** — bordered card with primary accent left border. 2-3 sentences. Readers who see nothing else should get the gist.
3. **Why** — motivation and before/after comparison (two-column grid)
4. **File tour** — collapsible cards per file. Each has: file path + badge (NEW/MOD/DEL) + line stats, a "why" paragraph, and important diff hunks. High-risk files expanded, safe files collapsed.
5. **Risk map** — visual chips showing which files need careful review vs. which are mechanical. Three tiers: attention (destructive), medium (warning), safe (success).
6. **Where to focus** — numbered callout cards. Each names a file/function and describes the concern.
7. **Test plan** — checkbox-style verification checklist
8. **Rollout** (if applicable) — phased deployment with feature flags

Use Pierre diffs via CDN for syntax-highlighted inline diffs — see `references/pr-components.md` for the pattern.

---

## Visual explainer path

For architecture diagrams, data tables, slide decks, project recaps, comparisons, and any other visual explanation.

**Before generating:**

1. Ensure `visual-explainer` is installed:
   - Check: `~/.claude/skills/visual-explainer/SKILL.md` or `~/.agents/skills/visual-explainer/SKILL.md`
   - If not found: do not install it on your own. Stop and ask the person whether to install it, showing the exact command:
     `npx skills add nicobailon/visual-explainer -g --yes`
     Run it only after they agree (their yes is the consent; without `--yes` the installer waits for input your shell can't give). They can also run the command themselves if they prefer. If they decline, say this path needs visual-explainer and stop. The Plan and PR paths do not need it and work without it.
2. Read visual-explainer's `SKILL.md` (workflow, diagram types, anti-slop rules)
3. Read the relevant visual-explainer references and templates for your content type
4. Read `references/theme-override.md` — Plannotator tokens replacing Nico's palettes
5. For zoomable Mermaid diagrams with controls and a caption: read `references/diagram-shell.md` and copy its shell — do not hand-roll viewport, canvas, or caption markup

Follow visual-explainer's structure, component classes (`.ve-card`, `.kpi-card`, `.pipeline`), and anti-slop rules. Overrides are the color/typography layer — Plannotator tokens instead of Nico's custom palettes — plus the zoomable diagram shell in `references/diagram-shell.md` when the deliverable has one.

---

## Design philosophy (all paths)

- **Whitespace is a feature.** Generous padding, large section gaps. If cramped, add space — don't shrink text.
- **One idea per viewport.** Hero section, then diagram, then detail grid — not all crammed together.
- **Show, don't describe.** A timeline shows sequencing. A diagram shows relationships. A code block shows the interface.
- **No time estimates.** Timelines show phases and dependencies. Never attach hour/day estimates.
