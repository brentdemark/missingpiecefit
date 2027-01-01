# Order service

A small backend for missingpiece.fit's "Have it made for you" step. The website stays on GitHub Pages; this runs on Google Cloud Run and only handles orders.

**What it does**

1. The site sends the order form plus each piece's files (cut SVG, sticker PNG, STL) to `POST /api/orders`.
2. The service saves them in a private Cloud Storage bucket under `orders/<order id>/`.
3. Then it does one of two things, depending on `FREE_ORDERS`:
   * **Free (beta):** it emails orders@missingpiece.fit a short notice linking to the orders page, and sends the customer a confirmation. (Until the orders page is set up, the notice carries the files as attachments instead.)
   * **Paid:** it sends the customer to Stripe Checkout. Stripe collects the address, payment and tax. When payment succeeds, Stripe calls `POST /api/stripe-webhook`, and the service marks the order paid and sends the same two emails.

**What it's built on**

* No npm dependencies. It uses Node's built-in `fetch` and `crypto` to call the Google and Stripe REST APIs.
* No key files. Email goes through the Gmail API with domain-wide delegation, limited to `gmail.send`, using a token the service account signs for itself.

At a few orders a week this stays inside Google Cloud's free tier: Cloud Run requests, 5 GB of Cloud Storage in us-central1, and 0.5 GB of Artifact Registry.

## Deploying

Deployment is automated. Infrastructure is in [`../infra`](../infra/README.md) as Terraform, and GitHub Actions tests, builds and deploys on every merge to `main`. See `infra/README.md` for the one-time bootstrap and for switching to paid orders.

## Day to day

* **The orders page** is https://missingpiece.fit/admin.html. Sign in with an account in `admin_emails`. It lists orders (To do / Shipped / All), shows each order's address, note and pieces, and downloads the files. The sticker download has the printer correction applied, if step 8 of the site was used in the same browser; "Original sticker" is the file as the customer sent it. Mark orders made, then shipped; shipping emails the customer, with an optional note such as a tracking number.
* **New orders** also arrive at orders@missingpiece.fit as a short notice with a link. Reply to it to reply to the customer.
* **Customer order page:** each confirmation email has a private link (`order.html#<order id>.<key>`) where the customer sees the order's status and can send a photo if the colors are off. Reports arrive as a "Color problem" email and show on the order in the orders page, where you tap matching spots on the photo, download a corrected sticker (a one-time fix, not saved as your printer correction) and mark it fixed, optionally emailing the customer. "Copy customer link" on an order gives you the link, making one for orders placed before links existed.
* **Order records and files** are also in the Cloud Console under Cloud Storage > Buckets > `<project>-orders` > `orders/`.
* **Logs** are under Cloud Run > missingpiece-orders > Logs.

## Developing

```
npm test                     # tests against fake Google and Stripe services
docker build -t orders .      # the production image
node test/dev-server.js      # local service on :8099 with fake Google and Stripe
```
`node test/dev-server.js` prints each email instead of sending it. Set `FREE_ORDERS=false` to try paid mode.
