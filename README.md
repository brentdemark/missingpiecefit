# Missing Piece Maker

Turn a phone photo of a gap in a jigsaw puzzle into a replacement piece: a Cricut cut file (SVG), a 3D-printable piece (STL) and a sticker of the missing picture (PNG, or a PDF sheet to print and trim).

Live at https://missingpiece.fit

Everything runs in the browser in a single `index.html`; there is no server and no build step. Photos never leave the user's device.

## Settings

Edit the `CONFIG` block near the top of the script in `index.html`:

- `orderEmail`: where made-to-order packages are emailed
- `freeLeft`: `true` while made-to-order pieces are free during the beta, `false` when you start charging
- `price`: the price line shown once pieces are paid
- `payLink`: the live Stripe Payment Link; its Pay button appears only when `freeLeft` is `false`
- `orderApi`: URL of the order service in `server/` (see `server/README.md`). When it's set and reachable, step 7 becomes an order form; when empty or down, the site falls back to the email order package.
- `unitPrice`, `shipFee`: used only to show a price estimate before Stripe checkout
- `supplies`: optional list of `{name, url}` supply links (shown only when not empty)

## Hosting

GitHub Pages from the `main` branch root. `CNAME` points the site at missingpiece.fit.
