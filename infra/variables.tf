variable "project_id" {
  description = "Google Cloud project id."
  type        = string
}

variable "region" {
  description = "Keep this in a Cloud Storage free-tier region: us-central1, us-east1 or us-west1."
  type        = string
  default     = "us-central1"
}

variable "site_url" {
  type    = string
  default = "https://missingpiece.fit"
}

variable "allowed_origins" {
  type    = list(string)
  default = ["https://missingpiece.fit", "https://www.missingpiece.fit"]
}

variable "mail_user" {
  description = "Workspace user the service sends mail as (through domain-wide delegation)."
  type        = string
  default     = "brent.demark@integralfunction.com"
}

variable "mail_from" {
  type    = string
  default = "Missing Piece Maker <orders@missingpiece.fit>"
}

variable "orders_to" {
  type    = string
  default = "orders@missingpiece.fit"
}

variable "feedback_to" {
  description = "Where the site's feedback form sends messages."
  type        = string
  default     = "admin@missingpiece.fit"
}

variable "free_orders" {
  description = "true during the beta. false sends customers to Stripe Checkout (needs stripe_enabled)."
  type        = bool
  default     = true
}

variable "stripe_enabled" {
  description = "Mount the Stripe secrets. Turn on only after both secrets have a version in Secret Manager."
  type        = bool
  default     = false
}

variable "stripe_price_id" {
  description = "Stripe price for one piece (price_...)."
  type        = string
  default     = ""
}

variable "stripe_shipping_rate_id" {
  description = "Stripe shipping rate for USPS mail (shr_...)."
  type        = string
  default     = ""
}

variable "order_retention_days" {
  description = "Order files are deleted after this many days (privacy policy says up to seven years)."
  type        = number
  default     = 2557
}

variable "google_client_id" {
  description = "OAuth web client id for the orders page sign-in (public, ends in .apps.googleusercontent.com). Empty keeps the orders page off."
  type        = string
  default     = ""
}

variable "admin_emails" {
  description = "Google accounts allowed on the orders page."
  type        = list(string)
  default     = ["brent.demark@integralfunction.com"]
}
