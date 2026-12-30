variable "project_id" {
  type = string
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "github_repo" {
  description = "owner/name of the only GitHub repo allowed to sign in."
  type        = string
  default     = "brentdemark/missingpiecefit"
}
