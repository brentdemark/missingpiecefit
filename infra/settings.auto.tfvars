# Day-to-day switches. Change here, open a pull request, merge: the pipeline applies it.
free_orders    = true
stripe_enabled = false

# Live Stripe ids ($3 piece, $2 USPS mail). Used once free_orders = false.
stripe_price_id         = "price_1UsCYxA3n4INJSXwLBCY6pR1"
stripe_shipping_rate_id = "shr_1UsCYzA3n4INJSXwKLteEH5t"

# Orders page sign-in (admin.html). Paste the OAuth client id here once it exists; empty keeps
# the page off and order emails keep their file attachments.
google_client_id = "311414045068-lb3j8hviink049igjcsu65ab5ppcdfni.apps.googleusercontent.com"
