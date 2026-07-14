# DESIGN: ShiftAssist × DeepRails demo UI brief

One dark, on-brand page. The narrative IS the layout: **left = what your users see** (the toy assistant), **right = what DeepRails sees** (the rails). A visitor should understand the product's value in 30 seconds without reading docs.

## 1. Brand tokens (DeepRails brand)

```css
:root {
  /* brand */
  --gold: #f3cb43; --gold-light: #f8dc6b; --gold-dark: #d4b038;
  --gold-deep: #daa520; --gold-dim: #b8941a;
  /* surfaces (dark theme only: this is DeepRails' identity) */
  --bg: #0a0a0a; --surface: #141416; --surface-2: #1c1c20; --border: #2a2a30;
  /* ink */
  --ink: rgba(255,255,255,.92); --ink-2: rgba(255,255,255,.64); --ink-3: rgba(255,255,255,.44);
  /* status (validated on --surface, see §5) */
  --pass: #34d399; --fail: #f87171; --warn: #fbbf24; --info: #22d3ee;
  /* type */
  --font: "Overused Grotesk", ui-sans-serif, system-ui, sans-serif;
  --radius: 12px;
}
```
Font: self-hosted `OverusedGrotesk-VF.woff2` (variable 300-900, `font-display: swap`). Type scale (Major Third-ish, base 16): 13 / 16 / 20 / 25 / 31 / 42. Weights carry hierarchy more than size. Line-height 1.5 body, 1.15 headings. Spacing: base-4 scale (4/8/12/16/24/32/48/64). Max content width 1200px.

## 2. Layout

- **Header** (slim): DeepRails icon + "Defend + Monitor · Live demo" + mode chip (`SIMULATION` amber-outline or `LIVE API` gold-solid) + GitHub-ish "How it works" link that opens the explainer.
- **Hero strip** (one line, dismissible on run): "This toy clinical assistant is *engineered to hallucinate*. Watch DeepRails catch and fix it in real time." + fictional-data disclaimer.
- **Two-column grid** (stack < 960px, rails panel becomes a slide-up sheet/tab):
  - **Left: ShiftAssist card** ("the product"). Scenario picker (3 curated cards + Custom), sabotage toggle ("Force hallucination": ON by default, styled as a hazard switch), Run button (gold, primary: the page's single primary action), then the chat area: question bubble, streaming answer bubble. When Defend finishes, the hallucinated draft gets struck through/dimmed with a red "Blocked by Defend" tag and the corrected answer appears beneath with a gold "Hallucination-safe" badge. A "view diff" toggle highlights changed spans.
  - **Right: Rails panel** ("the control room"). Vertical stage timeline: Generate → Evaluate → Correct → Log. Below it: **guardrail scorecards** (one row per metric: name, animated meter 0-100%, threshold tick, score %, pass/fail icon+word), **Why it failed** (analysis_of_failures), **What FixIt changed** (key_improvements list), attempt counter ("FixIt attempt 1 of 3"), Monitor line ("Event evt_… logged to Monitor" + console link in live mode).
- **Footer**: "Built with the DeepRails TypeScript SDK · `npm install github:deeprails/deeprails-typescript-sdk` · docs.deeprails.com" + code snippet toggle showing the actual submitEvent call (developer credibility: this is a dev-tool demo).

## 3. Choreography (the demo IS the motion)

Timeline per run (all ease-out entries, 150-400ms, respect `prefers-reduced-motion`: replace movement with opacity swaps):
1. Run pressed → button morphs to spinner state (no layout shift), stage 1 lights gold.
2. Tokens stream into the draft bubble (monospace caret pulse). Confidence is the villain: the draft looks authoritative.
3. `evaluating` → scorecards appear as shimmer skeletons staggered 50ms; stage 2 lights.
4. Each `evaluation` score animates its meter fill 400ms ease-out; failed metrics: meter in --fail, ✗ icon, row shakes 2px/300ms once; passed: --pass with ✓. Threshold tick visible on every meter.
5. `filtered:true` → draft bubble gets red left-border + "Blocked by Defend" tag, dims to 60%.
6. `correction` → stage 3; "FixIt rewriting…" with attempt counter; corrected text streams/fades in below the draft with gold left-border.
7. Re-evaluation animates the same meters to new values (meters MOVE, showing improvement: this is the money shot).
8. `final` → gold "Hallucination-safe ✓" badge scales in (0.95→1, 250ms); stage 4: Monitor logged line.
9. Idle state (before first run): explainer diagram of the loop (Generate → Evaluate → FixIt → Deliver) so the empty state teaches (empty states guide).

## 4. States (every one designed)

idle (teaching empty state) · streaming · evaluating (skeletons + staged status text "Scoring correctness…") · correcting · done-improved · done-clean (sabotage off: all green, "No correction needed") · done-failed (improvement_failed: honest amber "Defend flagged this but couldn't fully fix it: here's the chain") · error (friendly, retry button, no stack traces) · rate-limited ("Demo limit reached: try again in an hour"; keeps prior results visible) · custom-scenario validation (inline, on blur).

## 5. Dataviz rules (score meters)

Meters are single-value magnitude displays with a threshold marker: NOT multi-series charts; no legend needed, each meter is directly labeled with metric name + %. Status colors (--pass/--fail/--warn) are reserved for pass/fail semantics, never decorative, and always paired with an icon + word ("Pass"/"Fail") so color is never the sole channel. Meter track: --surface-2; fill: status color; threshold tick: --ink-3 with tiny label on hover/focus. Numbers in tabular-nums. No rainbow, no dual axis, nothing 3D.

## 6. Accessibility (WCAG 2.2 AA)

- Contrast: --ink on --bg 15:1; --gold on #0a0a0a ≈ 10.9:1 (AA/AAA); --fail #f87171 on #141416 ≈ 5.6:1; --pass #34d399 ≈ 8.6:1; verify all pairs ≥ 4.5:1 (text) / 3:1 (UI) in the a11y audit.
- Semantic landmarks (header/main/aside/footer), h1-h3 hierarchy, buttons are `<button>`, toggle is a real checkbox with `role="switch"` styling.
- `aria-live="polite"` region announcing phase changes + final verdict (one concise message per phase, not every token). Meters: `role="meter"` with `aria-valuenow/min/max` + accessible name.
- Full keyboard path: scenario cards are radio group (arrow keys), visible focus rings (2px --gold offset 2px), skip-to-results link while streaming.
- `prefers-reduced-motion`: kill shimmer/shake/streaming-caret animation; content appears via instant opacity.
- Touch targets ≥ 44px; page usable at 320px wide and 400% zoom.

## 7. Voice

DeepRails docs voice: confident, technical, no fluff. Microcopy examples: "Force hallucination" / "Run it" / "Blocked by Defend" / "Corrected by FixIt in 1 attempt" / "All guardrails passed: delivered as-is". Simulation banner: "Simulation mode: real API shapes, simulated scores. Add DEEPRAILS_API_KEY to go live." Never fake: mock mode is always labeled.
