// scripts/github-secrets.sh against fake gh and git on PATH: nothing reaches GitHub.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs `environment_secret preview NAME value` with fakes for gh and git; what it printed and recorded. */
const run = (fakes: { gh: string; git: string }, env: Record<string, string> = {}) => {
  const bin = mkdtempSync(join(tmpdir(), "kushi-fake-bin-"));
  dirs.push(bin);
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const script = `
    warn() { printf 'WARN %s\\n' "$1"; }
    note() { printf 'NOTE %s\\n' "$1"; }
    GREEN=""; RESET=""; WRITTEN_SECRET=(); SKIPPED=()
    source scripts/github-secrets.sh
    environment_secret preview PREVIEW_SETUP_CODE secret-value
    printf 'WRITTEN %s\\n' "\${WRITTEN_SECRET[@]}"
    printf 'SKIPPED %s\\n' "\${SKIPPED[@]}"
  `;
  return execFileSync("bash", ["-c", script], {
    encoding: "utf8",
    env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
  });
};

const GIT = 'echo "git@github.com:someone/kushi.git"';

describe("environment_secret", () => {
  test("sets the environment's secret with gh, passing the value on stdin", () => {
    const out = run({
      gh: 'read -r value; [[ "$value" == secret-value && "$*" == "secret set PREVIEW_SETUP_CODE --env preview" ]]',
      git: GIT,
    });

    expect(out).toContain("✓ set GitHub secret PREVIEW_SETUP_CODE");
    expect(out).toContain("WRITTEN PREVIEW_SETUP_CODE");
  });

  test("when gh is refused, names the environments page and the GH_TOKEN scope", () => {
    const out = run(
      { gh: 'echo "HTTP 403: Resource not accessible by integration" >&2; exit 1', git: GIT },
      { GH_TOKEN: "a-token-without-the-scope" },
    );

    expect(out).toContain("HTTP 403");
    expect(out).toContain("env -u GH_TOKEN");
    expect(out).toContain("https://github.com/someone/kushi/settings/environments");
    expect(out).toMatch(/SKIPPED GitHub secret PREVIEW_SETUP_CODE/);
    expect(out).not.toContain("WRITTEN PREVIEW_SETUP_CODE");
  });

  test("reads an https remote too, and says nothing of GH_TOKEN when there is none", () => {
    const out = run({
      gh: "exit 1",
      git: 'echo "https://github.com/someone/kushi.git"',
    });

    expect(out).toContain("https://github.com/someone/kushi/settings/environments");
    expect(out).not.toContain("GH_TOKEN");
  });
});
