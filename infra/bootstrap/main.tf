# Trust only: lets GitHub Actions sign in to this project, and nothing else.
# The pipeline creates and manages everything that runs (see ../main.tf).
#
#   gha-planner    any branch or pull request: read-only, for `terraform plan`
#   gha-terraform  only jobs in the GitHub "production" environment (limited to main): applies ../
#
# Changing this file is the one thing that needs an owner to re-run bootstrap.sh.

locals {
  state_bucket = "${var.project_id}-tfstate"
}

resource "google_project_service" "apis" {
  for_each           = toset(["iam.googleapis.com", "iamcredentials.googleapis.com", "sts.googleapis.com", "cloudresourcemanager.googleapis.com", "serviceusage.googleapis.com"])
  service            = each.value
  disable_on_destroy = false
}

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub OIDC"
  attribute_mapping = {
    "google.subject"        = "assertion.sub"
    "attribute.repository"  = "assertion.repository"
    "attribute.ref"         = "assertion.ref"
    "attribute.environment" = "assertion.environment"
  }
  # Tokens minted for any other repository are rejected outright.
  attribute_condition = "assertion.repository == '${var.github_repo}'"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

locals {
  pool       = google_iam_workload_identity_pool.github.name
  any_ref    = "principalSet://iam.googleapis.com/${local.pool}/attribute.repository/${var.github_repo}"
  # The provider only accepts tokens from var.github_repo, so matching the environment claim
  # here means "this repo's jobs in the production environment", independent of the
  # exact format GitHub uses for the token's subject.
  production = "principalSet://iam.googleapis.com/${local.pool}/attribute.environment/production"
}

/* ---------------------------------------------------------------- planner (read-only) */

resource "google_service_account" "planner" {
  account_id   = "gha-planner"
  display_name = "GitHub Actions: terraform plan (read-only)"
  depends_on   = [google_project_service.apis]
}

resource "google_project_iam_member" "planner" {
  for_each = toset(["roles/viewer", "roles/iam.securityReviewer"])
  project  = var.project_id
  role     = each.value
  member   = "serviceAccount:${google_service_account.planner.email}"
}

resource "google_storage_bucket_iam_member" "planner_state" {
  bucket = local.state_bucket
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.planner.email}"
}

resource "google_service_account_iam_member" "planner_wif" {
  service_account_id = google_service_account.planner.name
  role               = "roles/iam.workloadIdentityUser"
  member             = local.any_ref
}

/* ---------------------------------------------------------------- terraform (applies ../ from main) */

resource "google_service_account" "terraform" {
  account_id   = "gha-terraform"
  display_name = "GitHub Actions: terraform apply"
  depends_on   = [google_project_service.apis]
}

# Broad by necessity: it creates the app's service accounts and grants their roles.
resource "google_project_iam_member" "terraform" {
  for_each = toset([
    "roles/run.admin",
    "roles/storage.admin",
    "roles/artifactregistry.admin",
    "roles/secretmanager.admin",
    "roles/iam.serviceAccountAdmin",
    "roles/iam.serviceAccountUser",
    "roles/resourcemanager.projectIamAdmin",
    "roles/serviceusage.serviceUsageAdmin",
  ])
  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.terraform.email}"
}

resource "google_service_account_iam_member" "terraform_wif" {
  service_account_id = google_service_account.terraform.name
  role               = "roles/iam.workloadIdentityUser"
  member             = local.production
}
