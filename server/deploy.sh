#!/usr/bin/env bash
# Deploys the missingpiece.fit order service to Cloud Run.
# Run it from Google Cloud Shell (it has gcloud already):  cd server && ./deploy.sh
# Safe to run again: it only creates what's missing, and redeploys the code.
#
# Settings you can override, e.g.  FREE_ORDERS=false ./deploy.sh
#   PROJECT       Google Cloud project id (default: the one Cloud Shell has selected)
#   REGION        us-central1 (keep a free-tier region: us-central1, us-east1 or us-west1)
#   FREE_ORDERS   true during the beta, false to charge through Stripe
set -euo pipefail

PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-missingpiece-orders}"
BUCKET="${BUCKET:-${PROJECT}-orders}"
SA_NAME="orders-svc"
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
MAIL_USER="${MAIL_USER:-brent.demark@integralfunction.com}"
FREE_ORDERS="${FREE_ORDERS:-true}"

[ -n "$PROJECT" ] || { echo "No project selected. Run: gcloud config set project YOUR_PROJECT_ID"; exit 1; }
cd "$(dirname "$0")"
echo "Project $PROJECT, region $REGION, free orders: $FREE_ORDERS"
gcloud config set project "$PROJECT" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"

echo "== Turning on the APIs (first run takes a minute)"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  storage.googleapis.com iamcredentials.googleapis.com gmail.googleapis.com secretmanager.googleapis.com

echo "== Service account the order service runs as"
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SA_NAME" --display-name="missingpiece.fit order service"
# lets it sign its own short-lived token for sending mail (no key file anywhere)
gcloud iam service-accounts add-iam-policy-binding "$SA" --member="serviceAccount:$SA" \
  --role=roles/iam.serviceAccountTokenCreator --condition=None >/dev/null

echo "== Private storage bucket for order files: gs://$BUCKET"
gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 || \
  gcloud storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null

echo "== Build permissions for deploying from source"
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role=roles/run.builder --condition=None >/dev/null

echo "== Stripe settings (press Enter to keep what's already saved, or to skip while orders are free)"
secret() { # name prompt
  local name="$1" val
  read -rsp "$2: " val; echo
  if ! gcloud secrets describe "$name" >/dev/null 2>&1; then
    [ -n "$val" ] || return 0
    gcloud secrets create "$name" --replication-policy=automatic >/dev/null
  fi
  if [ -n "$val" ]; then printf '%s' "$val" | gcloud secrets versions add "$name" --data-file=- >/dev/null; echo "   saved $name"; fi
  gcloud secrets add-iam-policy-binding "$name" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null
}
secret stripe-secret-key "Stripe restricted key (rk_live_...)"
secret stripe-webhook-secret "Stripe webhook signing secret (whsec_...)"

CUR_ENV="$(gcloud run services describe "$SERVICE" --region="$REGION" --format=json 2>/dev/null || true)"
cur() { [ -n "$CUR_ENV" ] && printf '%s' "$CUR_ENV" | python3 -c "import json,sys;e=json.load(sys.stdin)['spec']['template']['spec']['containers'][0].get('env',[]);print(next((x.get('value','') for x in e if x['name']=='$1'),''))" || true; }
PRICE_ID="${PRICE_ID:-$(cur PRICE_ID)}"; SHIPPING_RATE_ID="${SHIPPING_RATE_ID:-$(cur SHIPPING_RATE_ID)}"
read -rp "Stripe price id for one piece (price_...) [${PRICE_ID:-none}]: " v; PRICE_ID="${v:-$PRICE_ID}"
read -rp "Stripe shipping rate id (shr_...) [${SHIPPING_RATE_ID:-none}]: " v; SHIPPING_RATE_ID="${v:-$SHIPPING_RATE_ID}"

cat > /tmp/mp-env.yaml <<EOF
BUCKET: "$BUCKET"
SITE_URL: "https://missingpiece.fit"
ALLOWED_ORIGINS: "https://missingpiece.fit,https://www.missingpiece.fit"
FREE_ORDERS: "$FREE_ORDERS"
MAIL_USER: "$MAIL_USER"
MAIL_FROM: "Missing Piece Maker <orders@missingpiece.fit>"
ORDERS_TO: "orders@missingpiece.fit"
SERVICE_ACCOUNT: "$SA"
PRICE_ID: "$PRICE_ID"
SHIPPING_RATE_ID: "$SHIPPING_RATE_ID"
EOF
SECRETS=()
gcloud secrets versions list stripe-secret-key --limit=1 --format='value(name)' 2>/dev/null | grep -q . && SECRETS+=("STRIPE_SECRET_KEY=stripe-secret-key:latest")
gcloud secrets versions list stripe-webhook-secret --limit=1 --format='value(name)' 2>/dev/null | grep -q . && SECRETS+=("STRIPE_WEBHOOK_SECRET=stripe-webhook-secret:latest")
SECRET_FLAG=(); [ ${#SECRETS[@]} -gt 0 ] && SECRET_FLAG=(--set-secrets="$(IFS=,; echo "${SECRETS[*]}")")

echo "== Building and deploying (2 to 4 minutes)"
gcloud run deploy "$SERVICE" --source . --region="$REGION" --service-account="$SA" \
  --no-invoker-iam-check --env-vars-file=/tmp/mp-env.yaml "${SECRET_FLAG[@]}" \
  --memory=256Mi --cpu=1 --min-instances=0 --max-instances=2 --concurrency=20 --timeout=60 --quiet

URL="$(gcloud run services describe "$SERVICE" --region="$REGION" --format='value(status.url)')"
CLIENT_ID="$(gcloud iam service-accounts describe "$SA" --format='value(oauth2ClientId)')"
echo
echo "Done. Order service: $URL"
curl -fsS "$URL/api/config" && echo
echo
echo "If you haven't yet, allow it to send mail as $MAIL_USER (one time):"
echo "  admin.google.com > Security > Access and data control > API controls > Manage domain-wide delegation > Add new"
echo "  Client ID:    $CLIENT_ID"
echo "  OAuth scopes: https://www.googleapis.com/auth/gmail.send"
echo
echo "Website: set orderApi:'$URL' in index.html CONFIG."
echo "Stripe webhook endpoint (for paid orders): $URL/api/stripe-webhook"
