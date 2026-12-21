import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { checkEntryName, type NameProblem, splitExtension } from "@kushi/core/core/vault/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";

/** What a name box (TextField in docs/design-system.md) says about a name it cannot take. */
export const problemText = (problem: NameProblem): string =>
  match(problem, {
    BlankName: (): string => "名稱不能是空白。",
    NameWithSlash: () => "名稱不能有「/」或「\\」。",
    DotName: () => "名稱不能以「.」開頭。",
    NameTaken: ({ taken }) => `這個目錄裡已經有「${taken}」。`,
  });

type RenameBoxProps = {
  /** The name now. */
  readonly name: string;
  /** Whether the whole name is selected at first, a folder's: otherwise the part before the extension. */
  readonly wholeName?: boolean;
  /** The names of everything else in the same folder. */
  readonly others: readonly string[];
  readonly style: CSSProperties;
  /**
   * Renaming ends: with the new name, or undefined to leave the name as it
   * is; `refocus` when it ended from the keyboard, so focus goes back to the
   * row.
   */
  readonly onEnd: (name: string | undefined, refocus: boolean) => void;
};

/**
 * A file tree row while it is renamed, in place: a box holding the name,
 * the part before the extension selected (a folder's whole name). Enter renames, Esc leaves it as
 * it was, and leaving the box renames too. A name it cannot take is said
 * under the box as it is typed; Enter then does nothing, and leaving the
 * box leaves the name as it was.
 */
export const RenameBox = (props: RenameBoxProps) => {
  const { name, wholeName = false, others, onEnd } = props;
  const box = useRef<HTMLInputElement>(null);
  const messageId = useId();
  const [value, setValue] = useState(name);
  // Ending once only: Enter or Esc take the box away, which may blur it too.
  const ended = useRef(false);
  const checked = value === name ? undefined : checkEntryName(value, others);
  const problem = checked?._tag === "Err" ? checked.error : undefined;

  useEffect(() => {
    const input = box.current;
    if (input === null) return;
    input.focus();
    input.setSelectionRange(0, wholeName ? name.length : splitExtension(name)[0].length);
  }, [name, wholeName]);

  const end = (refocus: boolean, keep: boolean) => {
    if (ended.current) return;
    ended.current = true;
    onEnd(keep || checked === undefined || checked._tag === "Err" ? undefined : value, refocus);
  };

  return (
    <div className="file-tree-rename" style={props.style}>
      <input
        ref={box}
        className="file-tree-rename-box"
        aria-label="新的名稱"
        aria-invalid={problem !== undefined}
        aria-describedby={problem === undefined ? undefined : messageId}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          // An input method's Enter picks a candidate; it does not rename.
          if (isCompositionEvent(event.nativeEvent)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            if (problem === undefined) end(true, false);
          } else if (event.key === "Escape") {
            event.preventDefault();
            end(true, true);
          }
        }}
        onBlur={() => end(false, false)}
      />
      {problem !== undefined && (
        <p id={messageId} className="file-tree-rename-problem">
          {problemText(problem)}
        </p>
      )}
    </div>
  );
};
