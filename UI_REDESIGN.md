# UI redesign brief — “Dark Cinematic Library”

Goal: make the app feel like a modern anime streaming product, taking inspiration from the provided Hianime reference (home + watch screenshots) without copying its branding, content, or exact assets.

## Direction

Move away from the current flat, blue, utility-tool aesthetic toward a dense, cinematic dark interface:

- deep slate/charcoal canvas with layered elevated panels
- one warm pink/rose accent used decisively for primary actions and active states
- poster art is the hero; metadata is compact and scannable
- blurred cover/banner art as a background treatment on the watch page and detail hero
- tight control clusters, short uppercase micro-labels, and generous visual breathing room around them

The product remains factual and functional: no fake scores, no fabricated providers, no invented episode URLs, and no regression of the existing flows.

## Palette

Use CSS variables; do not scatter hardcoded colors through view CSS.

- canvas: `#1D1E26`
- surface: `#242632`
- elevated: `#2B2E3C`
- border: `#383C4D`
- text: `#F4F5F9`
- secondary text: `#A8B0C2`
- primary accent: `#FFBADE`
- accent strong: `#F47FB8`
- accent contrast text: `#24131C`
- success: `#3ED39A`
- warning: `#F5BE57`
- error: `#FF6B6B`

Keep both dark and light themes valid. Light theme should use the same hierarchy with a deeper rose accent for contrast.

## Shell

- Top bar: compact, sticky, slightly translucent, with a clear wordmark and pill-style primary nav.
- Search: prominent in the header, with a defined submit action and visible focus/hover states.
- Active nav item: accent-tinted pill, not just colored text.
- Mobile: bottom tabs remain; active tab uses accent tint.
- Buttons/chips: pill-shaped or softly rounded; primary uses pink with dark text.
- Cards: semantic `<article>` roots with native links; hover only enhances affordance, never becomes the only way to discover information.

## Catalog / discovery

- Section headers use an eyebrow label + larger title + right-aligned meta/count.
- Poster grid: denser and more editorial, with 2:3 posters, subtle border, hover lift/zoom, bottom scrim, title and compact meta under the image.
- Score/format badges sit on the poster but must remain readable and never imply match confidence.
- Airing/trending sections should feel like rows/shelves, not bare data tables.
- Loading skeletons should match the final card geometry.

## Search / filters

- Filters as compact chips and native selects, with active chips clearly accented.
- Results count and active filter summary remain obvious.
- Empty/rate-limit/error states stay informative and action-oriented.

## Title detail

- Full-width banner with a dark gradient scrim; poster overlaps the banner.
- Title, score, format/year/status/genres, and primary actions sit in a compact hero block.
- Synopsis uses readable text only (never live upstream HTML).
- Provider matrix remains factual and progressive; visual density can increase, but provider status must stay explicit.
- Preserve the adult-content warning added by the XSS fix agent.

## Watch page

Reference layout on desktop:

- blurred show artwork backdrop behind the workspace
- left: compact numbered episode grid with jump/search and active episode in pink
- center: large player, then a tight control strip, then SUB/DUB server rows with active provider pills
- right: poster, title, compact badges, short synopsis, and “Up next” context
- on narrow screens, stack center → episode rail → info without horizontal overflow

Keep all player controls, keyboard shortcuts, failover announcements, ASS subtitle picker, and provider source switching intact.

## Accessibility / motion

- Keep 44px touch targets, visible focus rings, semantic landmarks, labels, and live regions.
- Respect `prefers-reduced-motion`; hover/translate effects must be subtle and disable cleanly.
- Never convey provider status by color alone.
- Keep text contrast compliant against artwork by using scrims and solid panel backgrounds.

## Ownership matrix (do not edit outside your scope)

- Shell system: `tokens.css`, `base.css`, `layout.css`, `components.css`, `utilities.css`, `index.html`
- Catalog surfaces: `views/catalog.css`, `views/discover.js`, `views/search.js`, `views/title.js`
- Manage surfaces: `views/manage.css`, `views/library.js`, `views/calendar.js`, `views/settings.js`
- Watch surfaces: `views/watch.css`, `player.js`, `subtitles.js`, `views/watch.js`, `main.js`, `public/vendor/libass/**`
- Server: `server/proxy.js`
