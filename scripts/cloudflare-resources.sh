# KV namespaces and R2 buckets, found or created with wrangler. Sourced by
# scripts/setup-cloudflare.sh and scripts/deploy-kushi.sh below their wizard
# library, once they define `wrangler` and `decide` (whose `kv-id` reads
# `wrangler kv namespace list` and prints the id of a title).

# kv_namespace TITLE prints the id of the KV namespace TITLE, created if missing;
# nothing when wrangler could not create it.
kv_namespace() {
  local title="$1" id
  id=$(wrangler kv namespace list 2>/dev/null </dev/null | decide kv-id "$title" || true)
  if [[ -z "$id" ]]; then
    wrangler kv namespace create "$title" </dev/null >/dev/null
    id=$(wrangler kv namespace list 2>/dev/null </dev/null | decide kv-id "$title" || true)
  fi
  printf '%s' "$id"
}

# r2_bucket NAME makes sure the R2 bucket NAME exists.
r2_bucket() {
  wrangler r2 bucket info "$1" </dev/null >/dev/null 2>&1 \
    || wrangler r2 bucket create "$1" </dev/null >/dev/null
}
