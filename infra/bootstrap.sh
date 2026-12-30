#!/usr/bin/env bash
# One-time setup, run by a project owner in Google Cloud Shell:
#   gcloud config set project YOUR_PROJECT_ID
#   git clone https://github.com/brentdemark/missingpiecefit.git && cd missingpiecefit/infra && ./bootstrap.sh
# It creates the Terraform state bucket and runs the first `terraform apply`, which creates
# everything else, including the accounts GitHub Actions uses from then on.
set -euo pipefail
PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-us-central1}"
[ -n "$PROJECT" ] || { echo "Run: gcloud config set project YOUR_PROJECT_ID"; exit 1; }
cd "$(dirname "$0")"

echo "== Project $PROJECT"
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com iam.googleapis.com \
  storage.googleapis.com sts.googleapis.com --project "$PROJECT"

STATE="gs://${PROJECT}-tfstate"
if ! gcloud storage buckets describe "$STATE" >/dev/null 2>&1; then
  echo "== Creating Terraform state bucket $STATE"
  gcloud storage buckets create "$STATE" --project "$PROJECT" --location="$REGION" \
    --uniform-bucket-level-access --public-access-prevention
  gcloud storage buckets update "$STATE" --versioning
fi

terraform init -input=false -backend-config="bucket=${PROJECT}-tfstate"
terraform apply -input=false -var="project_id=${PROJECT}" -var="region=${REGION}"

echo
echo "== Next steps"
echo "1. GitHub repo > Settings > Secrets and variables > Actions > Variables: add these"
terraform output -json github_variables | python3 -c 'import json,sys; [print(f"     {k} = {v}") for k,v in json.load(sys.stdin).items()]'
echo "2. GitHub repo > Settings > Environments > New environment 'production',"
echo "   Deployment branches: Selected branches > main"
echo "3. admin.google.com > Security > Access and data control > API controls > Manage domain-wide delegation > Add new"
echo "     Client ID:    $(terraform output -raw gmail_delegation_client_id)"
echo "     OAuth scopes: https://www.googleapis.com/auth/gmail.send"
echo "4. Run the 'Deploy' workflow in GitHub Actions (or push to main) to ship the first real image."
echo "5. Set CONFIG.orderApi in index.html to: $(terraform output -raw service_url)"
