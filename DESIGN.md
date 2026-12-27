# DESIGN.md — RAM Saver Showcase

Design system for the public GitHub Pages site in `docs/` (`https://wsixx.github.io/chrome-ram-saver/`).
Format follows [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md): the same nine sections
used by its Supabase and Vercel entries, which are the two references for this file.

- From **Supabase**: dark-native graphite surfaces (never pure black), one green-family accent used sparingly, a product-first, developer-facing voice.
- From **Vercel**: typographic austerity, tight display tracking, surfaces separated by tone instead of decoration, and evidence-first copy.
- From **RAM Saver itself**: the accent is the extension's own teal (`#0D9488`), and the one live element on the page is the thing the extension acts on, a Chrome tab strip.

The extension UI (`popup/`, `options/`) keeps its own `popup.css` / `options.css`. This file governs only the showcase in `docs/`.

---

## 1. Visual Theme & Atmosphere

A technical instrument panel, not a marketing page. The page claims one thing (idle tabs cost memory, and Chrome can discard them), and proves it in order: a tab strip you can operate, the guards that keep your work safe, the screens of the real extension, the audit trail, the install steps.

- **Idea:** the tab strip, which is what eats the RAM, becomes a bench the visitor operates. Every number on it comes from the real constants (60 MB per suspended tab, same as `RAM_PER_TAB_MB` in `utils/shared.js`).
- **Chapters, not blocks.** Sections are told apart by changing the whole ground colour (graphite, one step lighter graphite, paper, graphite). Nothing fades into anything.
- **No ornament.** Removing decoration leaves space; space is filled with scale, real content and real screenshots, never with another ornament.
- **Voice:** plain, specific, technical. It says `chrome.tabs.discard()`, `chrome.alarms`, `60 MB`, not "supercharge" or "seamless".

## 2. Color Palette & Roles

| Token | Hex | Role |
| --- | --- | --- |
| `--bg` | `#111315` | Page ground, 70–85% of the surface. Never `#000`. |
| `--surface` | `#181C20` | One tone step above ground: panels, fields, chapter two. |
| `--surface-2` | `#20262C` | A second step, only inside the tab-strip fragment. |
| `--ink` | `#F2F4F7` | Running text and headlines. 14:1 on `--bg`. |
| `--muted` | `#9BA5AF` | Secondary text only. 6.6:1 on `--bg`, 6.0:1 on `--surface`. |
| `--accent` | `#0D9488` | Teal of the extension. Primary button, focus ring, the "live" state. Under 5% of any screen. |
| `--accent-ink` | `#04201D` | Text on `--accent` (7.1:1). |
| `--accent-soft` | `#2DD4BF` | Accent used as *text or fill on dark grounds only* (suspended counter, selection). |
| `--paper` | `#F1F3F4` | The one inverted chapter (audit). |
| `--paper-surface` | `#E2E6E8` | Panel step inside the paper chapter. |
| `--paper-ink` | `#111315` | Text on paper. |
| `--paper-muted` | `#4A545C` | Secondary text on paper, 7.0:1. |
| `--warn` | `#E0A458` | Only inside the tab-strip fragment: "protected" reasons. |

Rules:

- One ground, one ink, one accent per chapter. The accent is not used for headings, bullets, icons or borders.
- Surfaces are separated by a tone step. No hairlines, no outlined boxes, no shadows at rest.
- No gradients anywhere (a neutral scrim over a photograph is the only exception; the page has none).
- Forbidden: violet/indigo, cream with terracotta.

## 3. Typography Rules

No web fonts are loaded (the site, like the extension, makes zero third-party requests). The stack is the system UI face, so it renders as Segoe UI on Windows, SF on macOS and the platform sans on Linux and Android.

```css
--font: system-ui, -apple-system, "Segoe UI Variable Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
--font-code: ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas, monospace; /* real <code>/<pre> and the [data-ui] fragment only */
```

| Step | Size | Leading | Tracking | Use |
| --- | --- | --- | --- | --- |
| `--step-display` | `clamp(2.75rem, 1.2rem + 6.4vw, 6.75rem)` | 0.95 | -0.04em | The `h1` only |
| `--step-head` | `clamp(2rem, 1.3rem + 3vw, 4rem)` | 1.02 | -0.03em | Section `h2` |
| `--step-lead` | `clamp(1.25rem, 1.1rem + 0.7vw, 1.625rem)` | 1.35 | -0.01em | Supporting line |
| `--step-body` | `clamp(1.0625rem, 1rem + 0.25vw, 1.1875rem)` | 1.55 | 0 | Paragraphs, lists |
| `--step-small` | `0.9375rem` | 1.45 | 0 | Captions, legal, table cells |

- Five steps maximum. Display ÷ body is at least 4.5 on desktop.
- Every heading (`h1`, `h2`, `h3`) fits in two lines or fewer at 1440, 768 and 390 px. Headlines are authored short (about 32 characters) and use `text-wrap: balance`.
- Statements and intro sentences are `<p>`, at 24–36 px, at most about 25 words.
- Sentence case. No all-caps, no letter-spaced micro-labels. No text under 13 px.
- `font-variant-numeric: tabular-nums` on every figure (MB, tab counts, times).
- Monospace is allowed only inside real `<code>` / `<pre>` and inside the `[data-ui]` fragment (tab URLs).

## 4. Component Stylings

- **Header:** plain bar on the page margins: wordmark (icon + "RAM Saver") left, four text links, language switch, one action. No glass, no blur, no pill container.
- **Primary button:** flat `--accent` fill, `--accent-ink` text, `border-radius: 2px`, 3rem tall, name of the action ("Download the .zip"). Press feedback `scale(0.98)` in 140 ms.
- **Secondary action:** a plain underlined text link. Never a second filled button on the same screen.
- **Language switch:** three text buttons `EN`, `PT`, `ES` in the header; the current one is `aria-current="true"` and in full ink, the others in `--muted`.
- **Tab-strip bench** (`[data-ui]`): a real fragment of a browser tab strip and its RAM readout, built in HTML. It keeps the product's own conventions inside (small radii, 1 px control borders, state chips). Rows are `<button>`s, operable by keyboard, with an `aria-live="polite"` status line.
- **Tables:** the immunity matrix is a real `<table>`; table cells may use a bottom line, as real tables are exempt from the no-rule rule.
- **Screenshots:** square corners, one treatment (untouched), full-bleed to the chapter edge on one side, captions are one plain sentence in body size.
- **Focus:** 2 px `--accent-soft` outline, 3 px offset, on every interactive element, on every ground (`--accent` on paper).

## 5. Layout Principles

- **Grid:** 12 columns, `column-gap: clamp(1rem, 2vw, 2rem)`.
- **Margins:** one equal pair, `--margin: clamp(1rem, 2.4vw, 2.25rem)`, used by the header, every chapter and the footer. A bleed starts on the margin and never moves it.
- **Chapter rhythm:** 120–200 px between chapters on desktop (`--section: clamp(5rem, 11vw, 12rem)`), 72–112 px on phones. The gap between chapters is always larger than any gap inside one.
- **Anchor lines:** text starts on column 1 or column 7. Two anchors for the whole page.
- **Neighbouring chapters never share a composition:**
  1. Hero: text 5 columns, live bench 7 columns.
  2. Guards: wide table 7 columns, real popup screenshot 5 columns, full height.
  3. Screens: uneven set of three real screenshots (7 / 5 / 12 columns), staggered.
  4. Audit (paper): large figures left, real `manifest.json` CSP excerpt right.
  5. Install: heading and Chrome Web Store button on the left, manual release ordered list on the right; compact footer with icon, wordmark, one-line description and links.
- **No empty halves:** when text takes one side, a picture, a list or a figure takes the other.

## 6. Depth & Elevation

Depth is a tone step, nothing else.

| Level | Treatment |
| --- | --- |
| Ground | `--bg` |
| Panel | `--surface` (one step) |
| Inside the bench fragment | `--surface-2`, 1 px control borders, as the product does |
| Floating | Nothing floats. The header is static. No menus, no dialogs. |
| Paper chapter | `--paper` ground, `--paper-surface` panel |

No `box-shadow`, `text-shadow`, `drop-shadow`, `backdrop-filter`, glow or blur on the page. The `[data-ui]` fragment may use the product's own borders.

## 7. Do's and Don'ts

**Do**

- Show the real thing: real screenshots of the loaded extension, a real CSP excerpt, the real `60 MB` constant.
- Keep every claim checkable in the repository (`manifest.json`, `PRIVACY.md`, CI jobs).
- Carry the idea through every chapter: figures in the audit chapter are the same units as the bench.
- Keep the page readable with JavaScript off: every chapter's text, the table and the screenshots are plain HTML.

**Don't**

- No eyebrow labels or pill badges above headings. No "New", no "v1.14" chip.
- No row of three icon cards. No icons in tinted squares.
- No gradients, glows, blobs, grain, grid lines or crosshair decoration.
- No index numbers (`01 / 02 / 03`), no "Step 1" labels. Order is shown with a real `<ol>`.
- No emoji in the layout, no styled accent word in a headline, no centred stack of heading + paragraph + two buttons.
- No invented proof: no customer logos, quotes, ratings or user counts.
- No stock phrases: unlock, supercharge, seamless, blazing fast, effortless, game-changing.
- No third-party requests of any kind: no CDN, web fonts, analytics, embeds.

## 8. Responsive Behavior

| Breakpoint | Composition |
| --- | --- |
| `≥ 1100px` | Full 12-column compositions as described in section 5. |
| `720–1099px` | Two-column compositions collapse to 6 + 6 or stack; the bench stays above the fold's end. |
| `< 720px` | Its own composition: bench first (full width, rows are 52 px tall for a thumb), then text; screenshots full width, one per row; table becomes stacked rows (label above value). |

- Margins never drop under 16 px. No horizontal scroll at 320 px.
- Touch targets are at least 44 × 44 px.
- `prefers-reduced-motion: reduce` keeps the final state and drops all travel. `prefers-color-scheme` is not used; the page is dark by design with one paper chapter.

## 9. Agent Prompt Guide

Quick reference for agents editing `docs/`:

```
Ground #111315 · panel #181C20 · ink #F2F4F7 · muted #9BA5AF
Accent #0D9488 (button + focus + live state only) · text-on-accent #04201D
Paper chapter #F1F3F4 / #E2E6E8 / ink #111315 / muted #4A545C
Radius 2px. No shadows, gradients, hairlines, eyebrows, emoji, numbering.
One face: system-ui. Mono only in <code>/<pre>/[data-ui].
Headlines <= 2 lines at 1440/768/390. Margins equal and 16-36px.
```

Prompts that work:

- "Add a chapter to `docs/index.html` following `DESIGN.md`: ground `--surface`, composition different from its neighbours, heading in two lines or fewer, content in all three locales in `docs/i18n-site.js`."
- "Add a locale key to `en`, `pt_BR` and `es` in `docs/i18n-site.js` and reference it with `data-site-i18n`."

Hard constraints inherited from `AGENTS.md`: zero runtime dependencies, no bundler, zero outbound requests, safe DOM (`textContent`, never `innerHTML`), trilingual parity, work on a branch and open a PR.
