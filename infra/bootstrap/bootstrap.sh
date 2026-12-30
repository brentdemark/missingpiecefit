#!/usr/bin/env bash
# One-time trust setup, run by a project owner in Google Cloud Shell:
#   gcloud config set project YOUR_PROJECT_ID
#   git clone https://github.com/brentdemark/missingpiecefit.git
#   cd missingpiecefit/infra/bootstrap && ./bootstrap.sh
#
# Creates only what GitHub Actions needs to sign in: the Terraform state bucket, the
# Workload Identity link to the repo, and the plan/apply accounts. It never touches the
# order service; the pipeline's first run creates that.
set -euo pipefail
PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-us-central1}"
[ -n "$PROJECT" ] || { echo "Run: gcloud config set project YOUR_PROJECT_ID"; exit 1; }
cd "$(dirname "$0")"

echo "== Project $PROJECT"
# Just enough for Terraform itself to run; the rest is enabled declaratively.
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com iam.googleapis.com \
  storage.googleapis.com --project "$PROJECT"

STATE="gs://${PROJECT}-tfstate"
if ! gcloud storage buckets describe "$STATE" >/dev/null 2>&1; then
  echo "== Creating Terraform state bucket $STATE"
  gcloud storage buckets create "$STATE" --project "$PROJECT" --location="$REGION" \
    --uniform-bucket-level-access --public-access-prevention
  gcloud storage buckets update "$STATE" --versioning
fi

terraform init -input=false -backend-config="bucket=${PROJECT}-tfstate"
terraform apply -input=false -var="project_id=${PROJECT}" -var="region=${REGION}"

cat <<EOF

== Done. Remaining one-time steps (all in web pages, no more commands):

1. GitHub repo > Settings > Environments > New environment "production"
     Deployment branches and tags: Selected branches > add "main"
2. GitHub repo > Settings > Secrets and variables > Actions > Variables tab > add:
$(terraform output -json github_variables | python3 -c 'import json,sys; [print(f"     {k} = {v}") for k,v in json.load(sys.stdin).items()]')
3. GitHub > Actions > Deploy > Run workflow. The first run creates the order service and prints
   the service URL and the Gmail Client ID in its summary.
4. admin.google.com > Security > Access and data control > API controls > Manage domain-wide
   delegation > Add new: that Client ID, scope https://www.googleapis.com/auth/gmail.send
EOF
