import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseJsonc } from "../jsonc.ts";
import { deployConfig } from "../self-host/self-host.ts";
import { type StorageIds, withStorage } from "./storage.ts";

const ids: StorageIds = {
  kvId: "prod-kv-id",
  bucket: "kushi-attachments",
  previewKvId: "preview-kv-id",
  previewBucket: "kushi-preview-attachments",
};

const repoConfig = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");

const record = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return Object.fromEntries(Object.entries(value));
};

const written = (source: string, given: StorageIds = ids): Record<string, unknown> => {
  const result = withStorage(source, given);
  if (!result.ok) throw new Error(result.problem);
  return record(parseJsonc(result.source));
};

describe("withStorage", () => {
  test("writes the production ids at the top level of the repo's wrangler.jsonc", () => {
    const config = written(repoConfig);
    expect(config["kv_namespaces"]).toEqual([{ binding: "OAUTH_KV", id: "prod-kv-id" }]);
    expect(config["r2_buckets"]).toEqual([
      { binding: "ATTACHMENTS", bucket_name: "kushi-attachments" },
    ]);
  });

  test("writes the preview-only ids into the previews block, keeping its Durable Objects", () => {
    const previews = record(written(repoConfig)["previews"]);
    expect(previews["kv_namespaces"]).toEqual([{ binding: "OAUTH_KV", id: "preview-kv-id" }]);
    expect(previews["r2_buckets"]).toEqual([
      { binding: "ATTACHMENTS", bucket_name: "kushi-preview-attachments" },
    ]);
    expect(previews["durable_objects"]).toEqual(
      record(record(parseJsonc(repoConfig))["previews"])["durable_objects"],
    );
  });

  test("drops the TODO the owner was asked to fill in", () => {
    const result = withStorage(repoConfig, ids);
    expect(result.ok && result.source).not.toContain("TODO(owner)");
  });

  test("changes nothing else in the file", () => {
    const before = record(parseJsonc(repoConfig));
    const after = written(repoConfig);
    const rest = ({
      kv_namespaces: _k,
      r2_buckets: _r,
      previews: _p,
      ...others
    }: Record<string, unknown>) => others;
    expect(rest(after)).toEqual(rest(before));
  });

  test("a second run with the same ids gives the same file", () => {
    const once = withStorage(repoConfig, ids);
    if (!once.ok) throw new Error(once.problem);
    expect(withStorage(once.source, ids)).toEqual(once);
  });

  test("a later run with new ids replaces the old ones", () => {
    const once = withStorage(repoConfig, ids);
    if (!once.ok) throw new Error(once.problem);
    const config = written(once.source, { ...ids, kvId: "new-kv", previewKvId: "new-preview-kv" });
    expect(config["kv_namespaces"]).toEqual([{ binding: "OAUTH_KV", id: "new-kv" }]);
    expect(record(config["previews"])["kv_namespaces"]).toEqual([
      { binding: "OAUTH_KV", id: "new-preview-kv" },
    ]);
  });

  test("refuses a config whose layout it does not know, instead of guessing", () => {
    const result = withStorage('{ "name": "kushi" }', ids);
    expect(result.ok).toBe(false);
  });

  test("a self-hosted deploy still binds the person's own resources, not the repo's", () => {
    const result = deployConfig(written(repoConfig), {
      accountId: "their-account",
      workerName: "kushi",
      domain: { kind: "workers.dev" },
      withApp: true,
      resources: { OAUTH_KV: "their-kv", ATTACHMENTS: "their-bucket" },
    });
    if (!result.ok) throw new Error(result.problem);
    expect(result.config["kv_namespaces"]).toEqual([{ binding: "OAUTH_KV", id: "their-kv" }]);
    expect(result.config["r2_buckets"]).toEqual([
      { binding: "ATTACHMENTS", bucket_name: "their-bucket" },
    ]);
    expect(result.config["previews"]).toBeUndefined();
  });
});
