# Infrastructure and deployment

Everything the order service runs on is defined in Terraform here. Changes reach production only through GitHub Actions.

```
pull request ──► CI: unit tests · docker build · terraform fmt/validate/plan (read-only account)
merge to main ─► Deploy: tests ─► terraform apply ─► build image ─► deploy to Cloud Run ─► smoke test
```

* **No keys.** GitHub signs in to Google Cloud with short-lived OIDC tokens (Workload Identity Federation). Google only accepts tokens minted for `brentdemark/missingpiecefit`.
* **Three accounts, each with only what it needs:**
  * `gha-planner` is read-only. It's used for pull request plans.
  * `gha-terraform` applies infrastructure.
  * `gha-deployer` can only push images and roll out new revisions of the one service.

  The last two only work from the GitHub `production` environment, which is limited to `main`.
* **Who owns what.** Terraform owns all configuration. The pipeline owns which image is running, so Terraform ignores the image field.
* **Settings are code.** Turning on paid orders, for example, is an edit to `settings.auto.tfvars` and goes through a pull request.
* **Secret values** (the Stripe keys) never go in Terraform or git. Terraform creates empty secrets; you add the values with `gcloud`, once.

| Resource | What it's for |
|---|---|
| Cloud Run `missingpiece-orders` | The service. Scales to zero, at most 2 instances, 256 MiB |
| Artifact Registry `missingpiece` | Container images. Keeps the 5 newest, which stays inside the free 0.5 GB |
| Bucket `<project>-orders` | Order files. Private, and files are deleted after 7 years |
| Bucket `<project>-tfstate` | Terraform state, versioned. Created by bootstrap |
| Secret Manager | `stripe-secret-key`, `stripe-webhook-secret` |
| Service account `orders-svc` | What the service runs as. Can write order files, read the Stripe secrets, and sign its own Gmail token |

## One-time bootstrap

1. **Project and billing.** In console.cloud.google.com, signed in as brent.demark@integralfunction.com:
   1. Create a project.
   2. Link billing.
   3. Under Billing > Budgets & alerts, add a **$5 budget** with email alerts.
2. **Run the bootstrap.** Open Cloud Shell, which already has `terraform` and `gcloud`, and run:
   ```
   gcloud config set project YOUR_PROJECT_ID
   git clone https://github.com/brentdemark/missingpiecefit.git
   cd missingpiecefit/infra && ./bootstrap.sh
   ```
   It creates the state bucket and runs the first `terraform apply` as you, the owner. Type `yes` at the plan. From then on, all changes go through the pipeline.
3. **GitHub variables.** Go to Settings > Secrets and variables > Actions > **Variables** and add the six values bootstrap printed. They're identifiers, not secrets.
4. **GitHub environment.** Go to Settings > Environments > New environment **`production`**. Set Deployment branches to **Selected branches: `main`**. If you want to approve each production change by hand, also add yourself as a required reviewer.
5. **Workspace mail permission.** Go to admin.google.com > Security > Access and data control > API controls > **Manage domain-wide delegation** > Add new. Enter the Client ID bootstrap printed, with scope `https://www.googleapis.com/auth/gmail.send`.
6. **First deploy.** Go to Actions > **Deploy** > Run workflow. This replaces the placeholder container with the real service.
7. **Connect the website.** In `index.html`, set `CONFIG.orderApi` to the service URL.

## Switching to paid orders

1. **Collect the Stripe values.** In the Stripe Dashboard, live mode:
   * a **restricted key** with "Checkout Sessions: Write"
   * the **price ID** of the $3 piece
   * the **shipping rate ID** for $2 USPS mail
   * a **webhook endpoint** at `<service URL>/api/stripe-webhook`, subscribed to `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Copy its signing secret.
2. **Add the secret values.** This is the only manual step, so they never touch git. In Cloud Shell, run:
   ```
   printf '%s' 'rk_live_...' | gcloud secrets versions add stripe-secret-key --data-file=-
   printf '%s' 'whsec_...'   | gcloud secrets versions add stripe-webhook-secret --data-file=-
   ```
3. **Open a pull request.** In `infra/settings.auto.tfvars`, set `free_orders = false`, `stripe_enabled = true`, and the price and shipping IDs. In `index.html`, set `freeLeft:false`.
4. **Check and merge.** Review the plan in the PR checks, then merge.

To rotate a Stripe key, add a new secret version as in step 2. Then run the Deploy workflow, so a new revision picks up `latest`.

## Running Terraform by hand

Normally you don't. If you need to, Cloud Shell works:
```
cd infra && terraform init -backend-config="bucket=YOUR_PROJECT_ID-tfstate"
terraform plan -var="project_id=YOUR_PROJECT_ID"
```
