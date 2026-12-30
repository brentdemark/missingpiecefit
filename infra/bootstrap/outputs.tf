output "github_variables" {
  description = "Repository variables the workflows read."
  value = {
    GCP_PROJECT_ID = var.project_id
    GCP_REGION     = var.region
    WIF_PROVIDER   = google_iam_workload_identity_pool_provider.github.name
    PLANNER_SA     = google_service_account.planner.email
    TERRAFORM_SA   = google_service_account.terraform.email
    DEPLOYER_SA    = "gha-deployer@${var.project_id}.iam.gserviceaccount.com" # created by the pipeline
  }
}
