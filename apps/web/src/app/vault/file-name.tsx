import { splitExtension } from "@kushi/core/core/vault/index.ts";

/** A file's name with its extension faint, so `.md` reads as a quiet suffix. */
export const FileName = (props: { readonly name: string }) => {
  const [base, extension] = splitExtension(props.name);
  return (
    <>
      {base}
      {extension !== "" && <span className="file-name-ext">{extension}</span>}
    </>
  );
};
