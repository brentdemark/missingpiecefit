output "service_url" {
  description = "Put this in CONFIG.orderApi in index.html."
  value       = google_cloud_run_v2_service.orders.uri
}

output "image" {
  value = local.image
}

output "gmail_delegation_client_id" {
  description = "Client ID to allow in Workspace domain-wide delegation, scope https://www.googleapis.com/auth/gmail.send"
  value       = google_service_account.runtime.unique_id
}

output "github_variables" {
  description = "Repository variables the workflows read (Settings > Secrets and variables > Actions > Variables)."
  value = {
    GCP_PROJECT_ID = var.project_id
    GCP_REGION     = var.region
    WIF_PROVIDER   = google_iam_workload_identity_pool_provider.github.name
    PLANNER_SA     = google_service_account.planner.email
    TERRAFORM_SA   = google_service_account.terraform.email
    DEPLOYER_SA    = google_service_account.deployer.email
  }
}
