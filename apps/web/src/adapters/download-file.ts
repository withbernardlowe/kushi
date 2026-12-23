/** A file of text for the person to keep. */
export type TextFile = {
  readonly name: string;
  /** Its MIME type. */
  readonly type: string;
  readonly text: string;
};

/** Has the browser save `file` where it saves downloads. Whether the person let it, no page can tell. */
export const downloadFile = ({ name, type, text }: TextFile): void => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The browser reads it only after this; a minute is far more than it needs.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
