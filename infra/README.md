# Infrastructure and deployment

Everything is declared in Terraform, and production changes only through GitHub Actions. Nobody runs commands against the service by hand.

```
pull request ──► CI: unit tests · docker build · terraform fmt/validate · terraform plan (read-only)
merge to main ─► Deploy: CI ─► terraform apply ─► sync Stripe secrets ─► build image ─► deploy to Cloud Run ─► smoke test
```

## How it fits together

| Folder | Holds | Applied by |
|---|---|---|
| `bootstrap/` | **Trust only.** The Workload Identity link that lets this repo's workflows sign in to Google Cloud, plus the read-only `gha-planner` and the `gha-terraform` accounts | An owner, once, with `bootstrap.sh` |
| `.` (this folder) | **Everything that runs.** APIs, the Cloud Run service, the order bucket, Artifact Registry, the Stripe secrets, the runtime account `orders-svc`, and the `gha-deployer` account | The pipeline, on every merge to `main` |

* **No keys anywhere.** GitHub signs in with short-lived OIDC tokens. Google only accepts tokens minted for `brentdemark/missingpiecefit`.
* **Least privilege:**
  * The planner is read-only and can run from any branch.
  * The terraform and deployer accounts only work from jobs in the GitHub `production` environment, which is limited to `main`.
  * The deployer can only push images and roll out new revisions of this one service.
* **Who owns what.** Terraform owns all configuration. The pipeline owns which image is running, so Terraform ignores the image field.
* **Settings are code.** Turning on paid orders is an edit to `settings.auto.tfvars` and goes through a pull request.
* **Stripe keys are GitHub secrets.** They're stored on the `production` environment. The pipeline copies them into Secret Manager and adds a version only when a value changes. They never appear in git or in Terraform state.

| Resource | What it's for |
|---|---|
| Cloud Run `missingpiece-orders` | The service. Scales to zero, at most 2 instances, 256 MiB |
| Artifact Registry `missingpiece` | Container images. Keeps the 5 newest, which stays within the free 0.5 GB |
| Bucket `<project>-orders` | Order files. Private, and files are deleted after 7 years |
| Bucket `<project>-tfstate` | Terraform state for both folders, versioned. Created by `bootstrap.sh` |
| Secret Manager | `stripe-secret-key`, `stripe-webhook-secret` |

## One-time setup

1. **Project and billing.** In console.cloud.google.com, signed in as brent.demark@integralfunction.com:
   1. Create a project.
   2. Link billing.
   3. Under Billing > Budgets & alerts, add a **$5 budget** with email alerts.
2. **Trust (the only command you run).** In Cloud Shell:
   ```
   gcloud config set project YOUR_PROJECT_ID
   git clone https://github.com/brentdemark/missingpiecefit.git
   cd missingpiecefit/infra/bootstrap && ./bootstrap.sh
   ```
   Review the plan and type `yes`. It creates the state bucket, the GitHub link, and the two pipeline accounts, nothing else.
3. **GitHub environment.** Go to Settings > Environments > New environment **`production`**. Under Deployment branches, choose Selected branches and add `main`. If you want to approve each production change, also add yourself as a required reviewer.
4. **GitHub variables.** Go to Settings > Secrets and variables > Actions > **Variables** and add the six values `bootstrap.sh` printed. They're identifiers, not secrets.
5. **First deploy.** Go to Actions > **Deploy** > Run workflow. This first run creates the whole service. Its summary shows the service URL and the Gmail Client ID.
6. **Workspace mail permission.** Go to admin.google.com > Security > Access and data control > API controls > **Manage domain-wide delegation** > Add new. Enter the Client ID from the run summary, with scope `https://www.googleapis.com/auth/gmail.send`.
7. **Connect the website.** Open a pull request that sets `CONFIG.orderApi` in `index.html` to the service URL, then merge it.
8. **Orders page sign-in.** Google doesn't let Terraform create sign-in clients, so this one is made in the console, once:
   1. In the Cloud Console for the project, open **Google Auth Platform**. If asked, set it up with app name "Missing Piece Maker", your email as support and contact email, and audience **Internal** (only your Workspace accounts can sign in).
   2. Go to **Clients** > **Create client**. Type **Web application**, name "Orders page". Under **Authorized JavaScript origins** add `https://missingpiece.fit`. No redirect URIs.
   3. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`; it isn't a secret). Open a pull request that sets `google_client_id` in `infra/settings.auto.tfvars`, then merge it. Allowed accounts are in `admin_emails` in `variables.tf`.

## Switching to paid orders

1. **Collect the Stripe values.** In the Stripe Dashboard, live mode:
   * a **restricted key** with "Checkout Sessions: Write"
   * the **price ID** of the $3 piece
   * the **shipping rate ID** for $2 USPS mail
   * a **webhook endpoint** at `<service URL>/api/stripe-webhook`, subscribed to `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Copy its signing secret.
2. **Add the GitHub secrets.** Go to Settings > Environments > `production` > **Environment secrets** and add `STRIPE_SECRET_KEY` (the restricted key) and `STRIPE_WEBHOOK_SECRET`.
3. **Open a pull request.**
   * In `infra/settings.auto.tfvars`, set `free_orders = false`, `stripe_enabled = true`, and the price and shipping IDs.
   * In `index.html`, set `freeLeft:false`.

   Review the plan in the PR checks, then merge.

**Rotating a key:** update the GitHub secret, then go to Actions > Deploy > Run workflow. The pipeline adds the new version, and the new revision picks it up.

## Changing the trust setup

Changing `bootstrap/` is rare; you'd only do it to rename the repo or change what the pipeline accounts can do. It's the one thing that needs an owner: re-run `bootstrap.sh` in Cloud Shell, which shows a plan before changing anything.
