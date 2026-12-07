# Anivexa Design System (Incumbent)

Practical reference for the existing shell. Tokens live in `public/styles/tokens.css`; base/reset in `public/styles/base.css`; shell/layout in `public/styles/layout.css`; shared controls in `public/styles/components.css`.

## Themes & Color Tokens

Themes are set on `<html data-theme="dark|light">` pre-paint; `data-adult-mode="on"` overlays either theme (Krazii crimson). Use tokens, never duplicate palette literals in component CSS.

| Role | Dark | Light | Adult |
|---|---|---|---|
| `--bg-canvas` | `#0B0D12` | `#F7F2F6` | `#100308` |
| `--bg-surface` / `--bg-elevated` | `#141720` | `#FFFFFF` / `#F0EAF0` | `#1B0A12` / `#240D18` |
| `--border-subtle` / `--border-strong` | white 7% / 14% | `#DFD3DD` / mixed | rose 12% / 26% |
| `--text-primary` / `--text-secondary` | `#F4F5F9` / `#B4BCCA` | `#24131C` / `#5D4B5A` | `#FFF3F7` / `#D9B8C6` |
| `--accent-primary` | `#FFBADE` | `#AD346C` | `#FF5C8A` |
| `--accent-strong` / `--accent-solid` | `#F47FB8` / `#FF4FA3` | `#8B2557` / `#C2186B` | `#FF2D6F` / `#FF174F` |
| `--accent-tint-bg/fg/border` | rose tint trio | rose tint trio | red tint trio |
| `--status-ready/warn/error` | `#3ED39A/#F5BE57/#FF6B6B` | `#147D57/#8A5A06/#C43232` | `#4BE0A0/#FFC857/#FF5470` |
| `--on-accent` | `#24131C` | `#FFFFFF` | `#FFFFFF` |
| `--focus-ring` | accent primary | accent strong | accent primary |

Derived: `--accent-soft/softer/line` are `color-mix()` from accent+surface; `--topbar-bg` is translucent surface. Artwork overlays use always-dark scrims: `--scrim`, `--art-scrim`, `--on-art:#FFFFFF`.

## Spacing, Radii, Layout

- Space scale: `--space-1..8` = 4 / 8 / 12 / 16 / 24 / 32 / 40 / 56px.
- Radii: `--radius-sm:8px`, `--radius-md:12px`, `--radius-lg:18px`, `--radius-pill:999px`.
- Shell metrics: `--topbar-height:64px`, `--bottom-tabs-height:64px`, `--touch-target:44px`, `--content-max:1440px`, `--poster-aspect:2/3`.
- Page container: `.page` max `--content-max`, centered, fluid clamp padding, extra bottom padding on mobile for bottom tabs + safe area.
- Poster grid: `repeat(auto-fill, minmax(clamp(140px,13vw,190px),1fr))`; mobile min 132px.

## Typography

- UI: `--font-ui` = Manrope variable 400–800, system fallbacks. Mono: `--font-mono`.
- Body: 1rem / 1.5; headings 720 weight, -0.02em tracking, `text-wrap: balance`. `h1`/`h2` use clamps; `h3` 1.125rem.
- Section titles: clamp 1.3–1.75rem, 750 weight, -0.03em; accent 28×3px rule via `::before`.
- Micro labels/meta: 0.7–0.8125rem, 600–750 weight, slight letter-spacing/tabular numerics where needed.

## Motion & Easing

- Durations: `--motion-fast:160ms`, `--motion-medium:240ms`, `--motion-slow:420ms`, `--motion-slower:760ms`.
- Easing: `--ease-out/in-out/emphatic` all `cubic-bezier(0.22,1,0.36,1)` (fast, monotonic).
- Motion only runs under `html.has-motion:not(.motion-paused)` and `prefers-reduced-motion: no-preference`. `html.motion-paused` kills animation/transition.
- Reduced motion: animations collapse to 120ms opacity-only fades; view transitions become fade; scroll behavior auto.
- Primitives: `[data-reveal]`, `.av-scroll-reveal` (view timeline when supported), `.av-pop`, `.av-view-enter/out`, `.av-press`, tactile `:active scale(0.97)`, hover lift `translateY(-2px)` on controls at `hover:hover`.

## Focus, Touch, Interaction

- Global focus-visible: `2px solid var(--focus-ring)`, `outline-offset:3px`; motion-enabled expands to 4px. Programmatic route focus `[tabindex="-1"]` suppresses outline.
- Touch targets: `--touch-target:44px`; base applies min block-size to buttons/inputs/selects/textarea/summary and `font-size:max(1rem,1em)` on form controls to avoid iOS zoom.
- Pointer fine: hover/scale effects gated by `@media (hover: hover)` / `(hover: hover) and (pointer: fine)` patterns; no reliance on hover for essential affordance.

## Glass / Translucent Panels

- Topbar/bottom tabs: `background: var(--topbar-bg)`, `backdrop-filter: blur(18px) saturate(140%)`, subtle border, shadow. `@supports`/forced-colors remove backdrop as needed.
- Overlay labels on art use `--scrim`/blur sparingly (score pill); art cards get `--art-scrim` gradient over images.

## Component Conventions

- **Topbar**: sticky, scroll-condenses via `@property --av-compact` + scroll timeline. Brand left, nav pill center, actions right. `.nav-indicator` slides to active link (JS sets width/translate). Desktop nav hidden <=720px; mobile bottom tabs fixed.
- **Nav links**: pill, icon+label, `aria-current="page"` / `.is-active` active state. Auth/account link keeps `min-inline-size:max-content`; search is the only shrinkable action. Secondary nav text uses a contrast-lifted mix of secondary+primary.
- **Buttons**: `.btn`, `.btn--primary` (solid accent), `.btn--ghost`, `.btn--icon` (44×44). Icon tooltips via `.has-tooltip::after` on hover/focus-visible.
- **Forms**: `.input/.select` 44px min height, surface bg, subtle border, accent focus ring, `::placeholder` secondary. Invalid uses `:user-invalid`.
- **Cards**: `.media-card` with poster aspect ratio, scrim, hover lift/zoom only on hover+no-reduced-motion, score pill overlay, 2-line clamped title.
- **Forced colors**: preserve borders/focus with system colors; active nav gets `Highlight/HighlightText`; decorative dots use `forced-color-adjust:none` where required.
- **A11y**: visible labels/`aria-label`, icon SVGs `aria-hidden`, keyboard focus-visible parity, no hover-only information, touch-safe targets.
