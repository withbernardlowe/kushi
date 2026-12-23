import { isNote, splitExtension, withoutNoteExtension } from "@kushi/core/core/vault/index.ts";

/** A file's name as a list of files says it: a note's without `.md`, any other's with its extension faint. */
export const FileName = (props: { readonly name: string }) => {
  if (isNote(props.name)) return withoutNoteExtension(props.name);
  const [base, extension] = splitExtension(props.name);
  return (
    <>
      {base}
      {extension !== "" && <span className="file-name-ext">{extension}</span>}
    </>
  );
};
