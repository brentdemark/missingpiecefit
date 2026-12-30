# GitHub Actions signs in with short-lived OIDC tokens (Workload Identity Federation). No keys.
#
#   planner   any branch or pull request in the repo: read-only, runs `terraform plan`
#   terraform jobs in the GitHub "production" environment: applies infrastructure
#   deployer  jobs in the GitHub "production" environment: pushes images, deploys new revisions
#
# Restrict the "production" environment to the main branch in the repo settings, so only
# merged code can reach the two powerful accounts.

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
  # Only tokens minted for this one repository are accepted at all.
  attribute_condition = "assertion.repository == '${var.github_repo}'"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

locals {
  pool       = google_iam_workload_identity_pool.github.name
  any_ref    = "principalSet://iam.googleapis.com/${local.pool}/attribute.repository/${var.github_repo}"
  production = "principal://iam.googleapis.com/${local.pool}/subject/repo:${var.github_repo}:environment:production"
}

/* ---------------------------------------------------------------- planner (read-only) */

resource "google_service_account" "planner" {
  account_id   = "gha-planner"
  display_name = "GitHub Actions: terraform plan (read-only)"
}

resource "google_project_iam_member" "planner" {
  for_each = toset(["roles/viewer", "roles/iam.securityReviewer"])
  project  = var.project_id
  role     = each.value
  member   = "serviceAccount:${google_service_account.planner.email}"
}

resource "google_service_account_iam_member" "planner_wif" {
  service_account_id = google_service_account.planner.name
  role               = "roles/iam.workloadIdentityUser"
  member             = local.any_ref
}

/* ---------------------------------------------------------------- terraform (applies infrastructure) */

resource "google_service_account" "terraform" {
  account_id   = "gha-terraform"
  display_name = "GitHub Actions: terraform apply"
}

# Broad by necessity (it manages IAM). Usable only from the protected production environment.
resource "google_project_iam_member" "terraform" {
  for_each = toset([
    "roles/run.admin",
    "roles/storage.admin",
    "roles/artifactregistry.admin",
    "roles/secretmanager.admin",
    "roles/iam.serviceAccountAdmin",
    "roles/iam.serviceAccountUser",
    "roles/iam.workloadIdentityPoolAdmin",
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

/* ---------------------------------------------------------------- deployer (ships new images only) */

resource "google_service_account" "deployer" {
  account_id   = "gha-deployer"
  display_name = "GitHub Actions: build and deploy"
}

resource "google_artifact_registry_repository_iam_member" "deployer_push" {
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_cloud_run_v2_service_iam_member" "deployer_run" {
  name     = google_cloud_run_v2_service.orders.name
  location = google_cloud_run_v2_service.orders.location
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deployer.email}"
}

# Deploying a revision that runs as orders-svc requires "act as" on that account only.
resource "google_service_account_iam_member" "deployer_actas" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_service_account_iam_member" "deployer_wif" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = local.production
}
