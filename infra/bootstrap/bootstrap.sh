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

# Cloud Shell no longer ships Terraform (its `terraform` is a stub that only prints install
# instructions), so install a pinned release into ~/.local/bin, which persists in Cloud Shell.
TF_VERSION="1.10.5"
real_tf() { terraform version -json 2>/dev/null | grep -q '"terraform_version"'; }
if ! real_tf; then
  echo "== Installing Terraform $TF_VERSION into ~/.local/bin"
  ARCH="$(dpkg --print-architecture 2>/dev/null || echo amd64)"
  ZIP="terraform_${TF_VERSION}_linux_${ARCH}.zip"
  TMP="$(mktemp -d)"
  curl -fsSL -o "$TMP/$ZIP" "https://releases.hashicorp.com/terraform/${TF_VERSION}/${ZIP}"
  curl -fsSL -o "$TMP/SHA256SUMS" "https://releases.hashicorp.com/terraform/${TF_VERSION}/terraform_${TF_VERSION}_SHA256SUMS"
  (cd "$TMP" && grep " ${ZIP}\$" SHA256SUMS | sha256sum -c -)
  mkdir -p "$HOME/.local/bin"
  unzip -o -q "$TMP/$ZIP" terraform -d "$HOME/.local/bin"
  rm -rf "$TMP"
  export PATH="$HOME/.local/bin:$PATH"
  real_tf || { echo "Terraform install failed"; exit 1; }
fi
terraform version | head -1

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
