terraform {
  required_version = ">= 1.6"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.14"
    }
  }
  # State lives in a versioned bucket made by bootstrap.sh. The bucket name is passed at init:
  #   terraform init -backend-config="bucket=<project>-tfstate"
  backend "gcs" {
    prefix = "missingpiece/infra"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
