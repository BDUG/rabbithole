# TLAL OS interface style

Shared browser chrome, desktop navigation and relay settings use the TLAL OS
design tokens in [the style guide](TLAL-OS-STYLE-GUIDE.md). The common browser
stylesheet is [theme.css](../shared-suite/theme.css); host styles and user
documents remain separate.

## Palette and typography

| Role | Color |
| --- | --- |
| Primary action / identity | Maroon `#8B1E3F` |
| Information / links / focus | Blue `#3F6F98` |
| Attention / progress accent | Orange `#D97A16` |
| Text | Graphite `#343B43` |
| Secondary / muted text | `#626A73` |
| Borders | `#D9DDE1` |
| Light surface / background / white | `#F5F6F7` / `#FAFAFA` / `#FFFFFF` |

Neutral surfaces dominate, followed by maroon, blue and restrained orange.
Primary actions use maroon with white text; secondary controls are neutral or
outlined. Selected controls use a border or indicator as well as color.
On light surfaces, use orange `#D97A16` for non-text accents. For orange text,
use dark orange `#8A4F12` and pair status colors with labels or shapes.

Variable **Inter** is bundled locally under [assets/fonts](../assets/fonts/Inter-LICENSE.txt),
with Helvetica Neue/Arial/sans-serif fallbacks. No remote font request is
needed. The bundled subset covers Latin; other scripts use browser fallbacks.
Body text uses comfortable line spacing, labels use medium weight, headings use
600–700, and numeric data uses tabular numerals. Source editors retain
monospace fonts; client document typography is preserved.

## Layout and identity

Use the shared 4/8/12/16/24/32/48/64/96px spacing tokens, predictable grids,
modest radii and restrained shadows. Chrome styles are separate from user
diagrams, photographs, slides, SVG content and preview frames. Brand colors are
not forced onto imported documents. Semantic validation colors remain
available. Reduced-motion preferences disable decorative interface
transitions.

The desktop wordmark is **TLAL OS**. The README illustration pairs the
supplied RabbitHole rabbit-agent mascot with the wordmark and slogan; it is not
master logo artwork.

## Verification

Run `BASE_URL=http://127.0.0.1:8000 node shared-suite/theme-browser-test.cjs`
with the local server and browser test dependencies available. This focused
check covers shared palette tokens, local font loading, controls and responsive
browser layout. It does not certify accessibility or every host integration.
