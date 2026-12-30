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
