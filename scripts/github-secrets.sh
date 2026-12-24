# GitHub Actions secrets of this repo's environments, set with gh. Sourced by
# scripts/setup-cloudflare.sh below its wizard library, whose own set_secret
# only checks `gh auth status`: that passes with a GH_TOKEN in the
# environment that lacks the secrets scope, and `gh secret set` then fails
# with 403. This one says why and where to set the secret by hand instead.
# Uses the library's warn, note, GREEN, RESET, WRITTEN_SECRET and SKIPPED.

# environments_page prints the URL where an environment's secrets are added by hand.
environments_page() {
  local url slug
  url=$(git remote get-url origin 2>/dev/null || true)
  slug="${url%.git}"
  slug="${slug#git@github.com:}"
  slug="${slug#ssh://git@github.com/}"
  slug="${slug#https://github.com/}"
  if [[ -n "$slug" && "$slug" != "$url" && "$slug" != *:* ]]; then
    printf 'https://github.com/%s/settings/environments' "$slug"
  else
    printf 'the repo on GitHub → Settings → Environments'
  fi
}

# environment_secret ENVIRONMENT NAME VALUE sets the secret NAME of ENVIRONMENT;
# when gh cannot, explains why and records it among what is left to do by hand.
# Never a secret of the whole repo: any branch's workflow could read that one.
environment_secret() {
  local environment="$1" name="$2" value="$3" problem="" page
  if command -v gh >/dev/null 2>&1; then
    if problem=$(printf '%s' "$value" | gh secret set "$name" --env "$environment" 2>&1 >/dev/null); then
      WRITTEN_SECRET+=("$name ($environment)")
      printf '  %s✓ set%s GitHub secret %s (%s)\n' "$GREEN" "$RESET" "$name" "$environment"
      return 0
    fi
  else
    problem="gh is not installed"
  fi
  page=$(environments_page)
  warn "寫不了 environment $environment 的 GitHub secret $name：${problem:-gh secret set failed}"
  if [[ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]]; then
    note "環境變數 GH_TOKEN（或 GITHUB_TOKEN）可能沒有寫入 secrets 的權限：試試 env -u GH_TOKEN -u GITHUB_TOKEN gh auth login，再重跑這一步。"
  fi
  note "也可以到 $page 打開 $environment，手動新增 $name。"
  SKIPPED+=("GitHub secret $name（到 $page 打開 $environment 手動新增）")
  return 0
}
