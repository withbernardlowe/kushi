// The flaky issues on GitHub, through `gh`: for CI's records
// (scripts/flaky/record.ts) and local observations (scripts/flaky/observe.ts).
import { spawn } from "node:child_process";
import { isRecord } from "../../packages/core/src/lib/record/index.ts";
import type { Action, FlakyIssue } from "./decide.ts";

/** Runs `gh` with the given stdin, resolving to its stdout; rejects when it fails. */
export const gh = (args: readonly string[], input?: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const repo = process.env["GITHUB_REPOSITORY"] || undefined;
    const child = spawn("gh", repo === undefined ? args : [...args, "--repo", repo], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`gh ${args[0]} ${args[1]} exited with ${code}: ${stderr.trim()}`));
    });
    // A gh that ends before reading its input: its exit code says what went wrong.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });

const strings = (value: unknown, field: string): string[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const text: unknown = isRecord(item) ? item[field] : undefined;
        return typeof text === "string" ? [text] : [];
      })
    : [];

/** An issue as `gh issue list --json` prints it, or undefined when it is not one. */
const parseIssue = (value: unknown): FlakyIssue | undefined => {
  if (!isRecord(value)) return undefined;
  const { number, state, body, labels, closedAt, comments } = value;
  if (typeof number !== "number" || typeof body !== "string") return undefined;
  return {
    number,
    state: state === "OPEN" ? "open" : "closed",
    body,
    labels: strings(labels, "name"),
    closedAt: typeof closedAt === "string" && closedAt !== "" ? new Date(closedAt) : null,
    comments: Array.isArray(comments)
      ? comments.flatMap((comment: unknown) => {
          if (!isRecord(comment)) return [];
          const { body: text, createdAt } = comment;
          if (typeof text !== "string" || typeof createdAt !== "string") return [];
          return [{ body: text, createdAt: new Date(createdAt) }];
        })
      : [],
  };
};

/**
 * Every issue labelled `flaky`, open and closed. `gh` returns the first 100
 * comments of each, which is more than a flaky issue gathers before it is
 * fixed. Past that the newest records go uncounted, but an issue still
 * waiting for triage with 100 comments has long reached the threshold for
 * `ready-for-agent`, unless a person put `needs-triage` back on purpose.
 */
export const fetchIssues = async (): Promise<FlakyIssue[]> => {
  const json = await gh([
    "issue",
    "list",
    "--label",
    "flaky",
    "--state",
    "all",
    "--limit",
    "500",
    "--json",
    "number,state,body,labels,closedAt,comments",
  ]);
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new Error("gh issue list printed no list");
  return list.map((item: unknown, index) => {
    const issue = parseIssue(item);
    if (issue === undefined) throw new Error(`gh issue list: item ${index} is not an issue`);
    return issue;
  });
};

/** Comments on an issue, resolving to the comment's URL. */
export const comment = async (issue: number, body: string): Promise<string> =>
  (await gh(["issue", "comment", String(issue), "--body-file", "-"], body)).trim();

/** Opens the issue `action` asks for, then comments its first record; resolves to the comment's URL. */
export const createIssue = async (
  action: Extract<Action, { _tag: "OpenIssue" }>,
): Promise<string> => {
  const labels = action.labels.flatMap((label) => ["--label", label]);
  const url = await gh(
    ["issue", "create", "--title", action.title, "--body-file", "-", ...labels],
    action.body,
  );
  const number = /\/issues\/(\d+)\s*$/.exec(url)?.[1];
  if (number === undefined) throw new Error(`gh issue create printed no issue URL: ${url}`);
  return comment(Number(number), action.comment);
};
