# Order service

A small backend for missingpiece.fit's "Have it made for you" step. The website stays on GitHub Pages; this runs on Google Cloud Run and only handles orders.

**What it does**

1. The site sends the order form plus each piece's files (cut SVG, sticker PNG, STL) to `POST /api/orders`.
2. The service saves them in a private Cloud Storage bucket under `orders/<order id>/`.
3. Then it does one of two things, depending on `FREE_ORDERS`:
   * **Free (beta):** it emails the order with the files attached to orders@missingpiece.fit, and sends the customer a confirmation.
   * **Paid:** it sends the customer to Stripe Checkout. Stripe collects the address, payment and tax. When payment succeeds, Stripe calls `POST /api/stripe-webhook`, and the service marks the order paid and sends the same two emails.

**What it's built on**

* No npm dependencies. It uses Node's built-in `fetch` and `crypto` to call the Google and Stripe REST APIs.
* No key files. Email goes through the Gmail API with domain-wide delegation, limited to `gmail.send`, using a token the service account signs for itself.

At a few orders a week this stays inside Google Cloud's free tier: Cloud Run requests, 5 GB of Cloud Storage in us-central1, and Cloud Build minutes.

## One-time setup

1. **Project and billing.** Signed in as brent.demark@integralfunction.com, go to console.cloud.google.com:
   1. Create a project, for example `missingpiece-fit`.
   2. Link a billing account.
   3. Under Billing > Budgets & alerts, add a **$5 budget** with email alerts.
2. **Deploy.** Open **Cloud Shell** (the `>_` button at the top of the console), then run:
   ```
   gcloud config set project missingpiece-fit
   git clone https://github.com/brentdemark/missingpiecefit.git
   cd missingpiecefit/server && ./deploy.sh
   ```
   While orders are free, press Enter at the Stripe prompts to skip them. At the end the script prints the service URL and a **Client ID**.
3. **Allow it to send mail.** Go to admin.google.com > Security > Access and data control > API controls > **Manage domain-wide delegation** > Add new:
   * Client ID: the one the script printed
   * Scope: `https://www.googleapis.com/auth/gmail.send`
4. **Connect the website.** In `index.html`, set `orderApi` in `CONFIG` to the service URL, then commit and push.

## Switching to paid orders

1. **Stripe Dashboard, live mode.** Create or collect these four things:
   * A **restricted key** with "Checkout Sessions: Write" permission. Copy it.
   * The **price ID** of the $3 piece product (`price_...`), from Product catalog.
   * The **shipping rate ID** for $2 USPS mail (`shr_...`), from Product catalog > Shipping rates.
   * A **webhook endpoint**. Go to Developers > Webhooks > Add endpoint and enter `<service URL>/api/stripe-webhook`. Subscribe it to `checkout.session.completed` and `checkout.session.async_payment_succeeded`, then copy its signing secret (`whsec_...`).
2. **Redeploy.** In Cloud Shell, run `cd missingpiecefit/server && git pull && FREE_ORDERS=false ./deploy.sh`. Paste the four values when asked. The keys go into Secret Manager and are never stored in the repo.
3. **Update the website.** In `index.html`, set `freeLeft:false` so the email fallback matches. The order form switches by itself: it asks the service which mode is on.

To go back to free, run `FREE_ORDERS=true ./deploy.sh` and press Enter at every prompt.

## Day to day

* **New orders** arrive at orders@missingpiece.fit with the files attached. Reply to an order email to reply to the customer.
* **Order records and files** are in the console under Cloud Storage > Buckets > `<project>-orders` > `orders/`.
* **Logs** are under Cloud Run > missingpiece-orders > Logs.

## Developing

```
npm test                     # tests against fake Google and Stripe services
node test/dev-server.js      # local service on :8099 with fake Google and Stripe
```
`node test/dev-server.js` prints each email instead of sending it. Set `FREE_ORDERS=false` to try paid mode.
