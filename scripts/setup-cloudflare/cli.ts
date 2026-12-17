// `node scripts/setup-cloudflare/cli.ts <command> ...`: the CI setup wizard's
// (scripts/setup-cloudflare.sh) way into storage.ts and the shared helpers in
// self-host.ts. Runs from the repo root. Problems go to stderr with exit code 1.
import { readFileSync, writeFileSync } from "node:fs";
import { namespaceId, registrationCode } from "../self-host/self-host.ts";
import { withStorage } from "./storage.ts";

const CONFIG = "wrangler.jsonc";

const fail: (problem: string) => never = (problem) => {
  process.stderr.write(`${problem}\n`);
  process.exit(1);
};

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const commands: Record<string, (args: readonly string[]) => void> = {
  /** stdin: `wrangler kv namespace list`; arg: title → its id, or nothing. */
  "kv-id": ([title = ""]) => {
    let list: unknown;
    try {
      list = JSON.parse(readFileSync(0, "utf8"));
    } catch {
      return; // wrangler printed no list (not logged in, wrong account): nothing found.
    }
    const id = namespaceId(list, title);
    if (id !== undefined) print(id);
  },

  /** args: KV id, bucket, preview KV id, preview bucket → rewrites wrangler.jsonc. */
  "write-config": ([kvId = "", bucket = "", previewKvId = "", previewBucket = ""]) => {
    if ([kvId, bucket, previewKvId, previewBucket].includes("")) {
      fail("write-config needs: <kv id> <bucket> <preview kv id> <preview bucket>");
    }
    const result = withStorage(readFileSync(CONFIG, "utf8"), {
      kvId,
      bucket,
      previewKvId,
      previewBucket,
    });
    if (!result.ok) fail(result.problem);
    writeFileSync(CONFIG, result.source);
  },

  /** A new registration code. */
  code: () => print(registrationCode(crypto.getRandomValues(new Uint8Array(32)))),
};

const [name = "", ...args] = process.argv.slice(2);
const command = commands[name] ?? fail(`unknown command: ${name}`);
command(args);
