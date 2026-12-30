locals {
  service = "missingpiece-orders"
  image   = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}/orders"
  # Cloud Run needs some image to create the service; the pipeline replaces it on the first deploy.
  placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
}

/* ---------------------------------------------------------------- APIs */

resource "google_project_service" "apis" {
  for_each = toset([
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "storage.googleapis.com",
    "secretmanager.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
    "gmail.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "serviceusage.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

/* ---------------------------------------------------------------- runtime identity */

resource "google_service_account" "runtime" {
  account_id   = "orders-svc"
  display_name = "missingpiece.fit order service (runtime)"
  depends_on   = [google_project_service.apis]
}

# Lets the service sign its own short-lived JWT for Gmail domain-wide delegation. No key files.
resource "google_service_account_iam_member" "runtime_self_sign" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_service_account.runtime.email}"
}

/* ---------------------------------------------------------------- storage */

resource "google_storage_bucket" "orders" {
  name                        = "${var.project_id}-orders"
  location                    = upper(var.region)
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  lifecycle_rule {
    condition { age = var.order_retention_days }
    action { type = "Delete" }
  }
  depends_on = [google_project_service.apis]
}

resource "google_storage_bucket_iam_member" "runtime_orders" {
  bucket = google_storage_bucket.orders.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.runtime.email}"
}

/* ---------------------------------------------------------------- images */

resource "google_artifact_registry_repository" "images" {
  repository_id = "missingpiece"
  location      = var.region
  format        = "DOCKER"
  description   = "Container images for the order service"

  # Stay inside the 0.5 GB free tier: keep the 5 newest images.
  cleanup_policy_dry_run = false
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions { keep_count = 5 }
  }
  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition { older_than = "604800s" }
  }
  depends_on = [google_project_service.apis]
}

/* ---------------------------------------------------------------- secrets (values are added by hand, never in Terraform) */

resource "google_secret_manager_secret" "stripe" {
  for_each  = toset(["stripe-secret-key", "stripe-webhook-secret"])
  secret_id = each.value
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_iam_member" "runtime_stripe" {
  for_each  = google_secret_manager_secret.stripe
  secret_id = each.value.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

/* ---------------------------------------------------------------- service */

resource "google_cloud_run_v2_service" "orders" {
  name                = local.service
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = true
  # Public endpoint without granting allUsers (which Workspace orgs usually forbid).
  invoker_iam_disabled = true

  template {
    service_account                  = google_service_account.runtime.email
    max_instance_request_concurrency = 20
    timeout                          = "60s"
    scaling {
      min_instance_count = 0
      max_instance_count = 2
    }
    containers {
      image = local.placeholder_image
      resources {
        limits   = { cpu = "1", memory = "256Mi" }
        cpu_idle = true
      }
      dynamic "env" {
        for_each = {
          BUCKET           = google_storage_bucket.orders.name
          SITE_URL         = var.site_url
          ALLOWED_ORIGINS  = join(",", var.allowed_origins)
          FREE_ORDERS      = tostring(var.free_orders)
          MAIL_USER        = var.mail_user
          MAIL_FROM        = var.mail_from
          ORDERS_TO        = var.orders_to
          SERVICE_ACCOUNT  = google_service_account.runtime.email
          PRICE_ID         = var.stripe_price_id
          SHIPPING_RATE_ID = var.stripe_shipping_rate_id
        }
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = var.stripe_enabled ? {
          STRIPE_SECRET_KEY     = google_secret_manager_secret.stripe["stripe-secret-key"].secret_id
          STRIPE_WEBHOOK_SECRET = google_secret_manager_secret.stripe["stripe-webhook-secret"].secret_id
        } : {}
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    # The pipeline owns the image; Terraform owns everything else.
    ignore_changes = [template[0].containers[0].image, client, client_version]
  }

  depends_on = [
    google_project_service.apis,
    google_secret_manager_secret_iam_member.runtime_stripe,
    google_storage_bucket_iam_member.runtime_orders,
  ]
}

check "paid_mode_ready" {
  assert {
    condition     = var.free_orders || (var.stripe_enabled && var.stripe_price_id != "")
    error_message = "free_orders = false needs stripe_enabled = true and stripe_price_id set."
  }
}

/* ---------------------------------------------------------------- Terraform state bucket (created by bootstrap.sh) */

resource "google_storage_bucket_iam_member" "state_planner" {
  bucket = "${var.project_id}-tfstate"
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.planner.email}"
}
