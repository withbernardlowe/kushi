# GitHub Actions secrets of this repo, set with gh. Sourced by
# scripts/setup-cloudflare.sh below its wizard library, whose own set_secret
# only checks `gh auth status`: that passes with a GH_TOKEN in the
# environment that lacks the secrets scope, and `gh secret set` then fails
# with 403. This one says why and where to set the secret by hand instead.
# Uses the library's warn, note, GREEN, RESET, WRITTEN_SECRET and SKIPPED.

# secrets_page prints the URL where a new secret of this repo is added by hand.
secrets_page() {
  local url slug
  url=$(git remote get-url origin 2>/dev/null || true)
  slug="${url%.git}"
  slug="${slug#git@github.com:}"
  slug="${slug#ssh://git@github.com/}"
  slug="${slug#https://github.com/}"
  if [[ -n "$slug" && "$slug" != "$url" && "$slug" != *:* ]]; then
    printf 'https://github.com/%s/settings/secrets/actions/new' "$slug"
  else
    printf 'the repo on GitHub → Settings → Secrets and variables → Actions'
  fi
}

# repo_secret NAME VALUE sets the secret NAME; when gh cannot, explains why
# and records it among what is left to do by hand.
repo_secret() {
  local name="$1" value="$2" problem="" page
  if command -v gh >/dev/null 2>&1; then
    if problem=$(printf '%s' "$value" | gh secret set "$name" 2>&1 >/dev/null); then
      WRITTEN_SECRET+=("$name")
      printf '  %s✓ set%s GitHub secret %s\n' "$GREEN" "$RESET" "$name"
      return 0
    fi
  else
    problem="gh is not installed"
  fi
  page=$(secrets_page)
  warn "寫不了 GitHub secret $name：${problem:-gh secret set failed}"
  if [[ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]]; then
    note "環境變數 GH_TOKEN（或 GITHUB_TOKEN）可能沒有寫入 secrets 的權限：試試 env -u GH_TOKEN -u GITHUB_TOKEN gh auth login，再重跑這一步。"
  fi
  note "也可以到 $page 手動新增 $name。"
  SKIPPED+=("GitHub secret $name（到 $page 手動新增）")
  return 0
}
