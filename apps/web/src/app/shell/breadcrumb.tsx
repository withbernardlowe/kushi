import { useMatch, useParams } from "@tanstack/react-router";
import { Fragment } from "react";
import { parseNotePath, splitExtension } from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { useVault } from "../vault/vault-context.ts";

/**
 * Where the open note is: its folders, then its name, none of them links
 * (AppShell in docs/design-system.md). Before a note is picked, the vault's
 * name; on the activity log, 活動紀錄.
 */
export const Breadcrumb = () => {
  const vault = useVault();
  const { _splat: raw } = useParams({ strict: false });
  const onActivity = useMatch({ from: "/activity", shouldThrow: false }) !== undefined;
  if (onActivity) return <p className="breadcrumb">活動紀錄</p>;
  const segments = match(parseNotePath(raw ?? ""), {
    Ok: ({ value }): readonly string[] | undefined => value.split("/"),
    Err: () => undefined,
  });
  if (segments === undefined) {
    return <p className="breadcrumb">{vault.name}</p>;
  }
  const folders = segments.slice(0, -1);
  const [stem, extension] = splitExtension(segments.at(-1) ?? "");
  return (
    <p className="breadcrumb">
      {folders.map((folder, index) => (
        <Fragment key={folders.slice(0, index + 1).join("/")}>
          <span className="breadcrumb-folder">{folder}</span>
          <span className="breadcrumb-folder"> / </span>
        </Fragment>
      ))}
      <span className="breadcrumb-name">{stem}</span>
      <span className="breadcrumb-extension">{extension}</span>
    </p>
  );
};
