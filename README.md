# Missing Piece Maker

Turn a phone photo of a gap in a jigsaw puzzle into a replacement piece: a Cricut cut file (SVG), a 3D-printable piece (STL) and a sticker of the missing picture (PNG, or a PDF sheet to print and trim).

Live at https://missingpiece.fit

The app runs entirely in the browser from a single `index.html`, with no build step. Photos never leave the user's device. A small order service handles made-to-order pieces and the feedback form.

| Folder | What's in it |
|---|---|
| `/` | The website: `index.html`, `privacy.html`, the orders page `admin.html` + `admin.js`, and the customer order page `order.html` + `order.js`, served by GitHub Pages |
| `server/` | Order and feedback service (Node, no dependencies) on Google Cloud Run. See [server/README.md](server/README.md) |
| `infra/` | Terraform for everything on Google Cloud, applied by the pipeline. See [infra/README.md](infra/README.md) |
| `.github/` | CI on pull requests; Deploy on merge to `main`; Dependabot |

## Settings

Edit the `CONFIG` block near the top of the script in `index.html`:

- `orderEmail`: where email order packages go (used when online ordering is unavailable)
- `freeLeft`: `true` while made-to-order pieces are free during the beta, `false` when you start charging
- `price`: the price line shown once pieces are paid
- `payLink`: the live Stripe Payment Link; its Pay button appears only when `freeLeft` is `false`
- `orderApi`: URL of the order service in `server/` (see `server/README.md`). When it's set and reachable, step 7 becomes an order form; when empty or down, the site falls back to the email order package.
- `unitPrice`, `shipFee`: used only to show a price estimate before Stripe checkout
- `supplies`: optional list of `{name, url}` supply links (shown only when not empty)

## Hosting

GitHub Pages from the `main` branch root. `CNAME` points the site at missingpiece.fit.
