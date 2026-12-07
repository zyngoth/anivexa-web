# Anivexa Motion Layer Contract

Goal: make the app feel great with lots of motion while keeping it fast, accessible, and stable. Visual palette changes are out of scope; this pass is motion + micro-interactions + route/entrance choreography.

## Global rules

- Animate `opacity`, `transform`, `translate`, `scale`, `clip-path`, `filter` (briefly), and `background-position` only when necessary. Avoid layout-thrashing properties.
- Every spatial animation must be gated behind `html.has-motion` and `@media (prefers-reduced-motion: no-preference)`.
- Color/background transitions may remain in reduced motion.
- If an animation is disabled, content must still be visible in its final state.
- Do not use rapid flashing (max 3 flashes/second).
- Any infinite/looping animation longer than 5s must have a visible pause control. The global topbar provides `#motion-toggle`; use it for persistent loops.
- Keep CSS custom-property colors token-driven; no hardcoded hex/rgb/hsl in view CSS.

## Shared tokens (owned by shell agent)

Implement these in `public/styles/tokens.css`, preserving existing names:

```css
--motion-fast: 160ms;      /* existing */
--motion-medium: 240ms;    /* existing */
--motion-slow: 420ms;
--motion-slower: 760ms;
--ease-out: cubic-bezier(0.22, 1, 0.36, 1);
--ease-in-out: cubic-bezier(0.22, 1, 0.36, 1);
--ease-emphatic: cubic-bezier(0.22, 1, 0.36, 1);
```

One monotonic curve drives every interaction. Do not add `linear()` overshoot curves: they read as sluggish and are detected as AI-slop motion.

## Shared classes and keyframes (owned by shell agent)

Define globally in `base.css` / `components.css` / `layout.css` / `utilities.css`:

- `html.has-motion` — set by `public/js/motion.js` only when motion is allowed.
- `html.motion-paused` — set only by the global motion toggle.
- `html.reduced-motion` — set when `prefers-reduced-motion: reduce` matches; animations become simple 120ms opacity fades.
- `[data-reveal]` — progressive reveal; hidden/translated only under `.has-motion`, revealed with `.is-revealed` added by `motion.js`.
- `[data-reveal].is-revealed` — final visible state.
- `.av-stagger` — children use `animation-delay: calc(var(--i, 0) * 55ms)` or `transition-delay: var(--reveal-delay, 0ms)`.
- `.av-scroll-reveal` — native scroll-driven reveal using `@supports ((animation-timeline: view()) and (animation-range: entry))`; decorative only, no JS fallback required.
- `.av-press` — press feedback; global buttons/links also get `:active { scale: .97 }` under `.has-motion`.
- `.av-sheen` — pseudo-element diagonal light sweep, triggered on hover/focus-within.
- `.av-shimmer` — skeleton shimmer; must pause under `motion-paused`.
- `.av-pop` — one-shot pop keyframe.
- `.av-view-enter` — applied by `main.js` to `#main` after each route render.

Keyframe names:

- `av-rise`
- `av-fade`
- `av-pop`
- `av-slide-up`
- `av-slide-right`
- `av-sheen`
- `av-shimmer`
- `av-pulse-ring`
- `av-float`
- `av-view-in`
- `av-view-out`

View files may use these classes/keyframes but must not redefine them.

## Shared JS API (owned by integrator)

`public/js/motion.js` exports:

- `initMotion()`
- `motionEnabled()`
- `isPaused()`
- `setPaused(value)`
- `observeReveals(scope = document)`
- `runViewTransition(update)`
- `pulseElement(el, className = 'is-pulsed')`

It also sets `window.AnivexaMotion` with the same methods for async view code.

`main.js` imports `motion.js`, initializes it, wraps route DOM updates in `runViewTransition()`, calls `observeReveals(main)` after each render, adds `.av-view-enter`, and moves focus to the new heading (or `#main`) after the transition.

`nav.js` owns the global topbar motion-toggle button (`#motion-toggle`) with accessible label text switching between `Pause motion` / `Play motion`. Do not set `aria-pressed` on it.

## Ownership

Do not edit files outside your assigned list.

### Agent: shell / design system

Owns:

- `public/styles/tokens.css`
- `public/styles/base.css`
- `public/styles/layout.css`
- `public/styles/components.css`
- `public/styles/utilities.css`
- `public/index.html`

Tasks:

- Add motion tokens and shared classes/keyframes above.
- Add global interactive feedback: hover lift, press scale, focus ring, springy active nav pill.
- Add subtle topbar shrink/glow on scroll using scroll-driven CSS with `@supports`, no JS.
- Add animated toast entry/exit and button shine.
- Add reduced-motion and `motion-paused` blocks that leave content visible.
- Keep all existing classes and route structure intact.

### Agent: catalog views

Owns:

- `public/styles/views/catalog.css`
- `public/js/views/discover.js`
- `public/js/views/search.js`
- `public/js/views/title.js`

Tasks:

- Add a large cinematic hero on Discover with layered art, gradient scrim, slow Ken Burns/float backdrop, and staggered content reveal.
- Give every pauseable looping hero animation a `data-motion-loop` marker; the global toggle handles pausing by adding `motion-paused` to `<html>`.
- Add staggered poster/card entrances using `data-reveal` and `--reveal-delay`.
- Add hover/focus sheen, image zoom, badge lift, and shelf scroll-snap polish.
- Add search filter chip spring feedback and animated active-filter summary.
- Add title banner parallax/reveal, poster pop-in, synopsis reveal, and provider matrix entrance stagger.
- After async content renders, call `window.AnivexaMotion?.observeReveals?.(root)`.
- Preserve all existing data logic, guards, XSS fixes, and mature filtering.

### Agent: watch view

Owns:

- `public/styles/views/watch.css`
- `public/js/views/watch.js`
- `public/js/components/player.js`
- `public/js/components/episodeRail.js`
- `public/js/components/providerMatrix.js`

Do not edit `subtitles.js`.

Tasks:

- Add cinematic backdrop slow drift, player fade/scale-in, and a control strip slide-up.
- Add staggered episode tile entrance and springy active-tile pop.
- Add provider pill hover/focus/active animations and a small animated “auto failover” indicator.
- Animate source-panel expansion/collapse and synopsis read-more.
- Add loading-state shimmer improvements using `.av-shimmer`.
- Preserve opaque episode IDs, player stale-load guards, HLS behavior, provider failover, and all existing accessibility attributes.

### Agent: manage views

Owns:

- `public/styles/views/manage.css`
- `public/js/views/library.js`
- `public/js/views/calendar.js`
- `public/js/views/settings.js`

Tasks:

- Add library tab indicator slide, poster-row stagger, progress-bar fill-in, and animated empty-state entrance.
- Add calendar day-panel stagger, time-badge pop, and day-count reveal.
- Add settings switch spring, provider-priority reorder feedback, and telemetry metric count-up (respecting reduced motion).
- Add skeleton/loading shimmer improvements.
- After async content renders, call `window.AnivexaMotion?.observeReveals?.(root)`.
- Preserve all guards, independent request tokens, hideMature behavior, and import/export logic.

## Verification contract

All agents must run:

- `node --check --input-type=module < file` for edited JS.
- CSS brace/paren balance check.
- No hardcoded palette colors in view CSS.
- No horizontal overflow at 390px.
- No console errors.
