terraform {
  required_version = ">= 1.6"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }
  # Same state bucket as the app, different prefix. bootstrap.sh passes the bucket name.
  backend "gcs" {
    prefix = "missingpiece/bootstrap"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
