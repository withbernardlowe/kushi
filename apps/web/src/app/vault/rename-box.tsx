import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { checkEntryName, type NameProblem, splitExtension } from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { useInPlaceBox } from "../shell/in-place-box.ts";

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
   * What it names: an entry already there (the default), or something new
   * (a folder about to be made), whose name it starts with is checked and
   * taken too, and where leaving the box or Enter on an empty one makes
   * nothing.
   */
  readonly naming?: "existing" | "new";
  /**
   * Renaming ends: with the new name, or undefined to leave the name as it
   * is; `refocus` when it ended from the keyboard, so focus goes back to the
   * row. Resolving to false, the name could not be taken after all (taken
   * outside Kushi meanwhile): the box stays, for another name.
   */
  readonly onEnd: (name: string | undefined, refocus: boolean) => void | Promise<boolean>;
};

/**
 * A file tree row while it is renamed, in place: a box holding the name,
 * the part before the extension selected (a folder's whole name). Enter renames, Esc leaves it as
 * it was, and leaving the box renames too. A name it cannot take is said
 * under the box as it is typed; Enter then does nothing, and leaving the
 * box leaves the name as it was. Naming something new (`naming`), it is the
 * same box, but only Enter on a name it can take makes anything.
 */
export const RenameBox = (props: RenameBoxProps) => {
  const { name, wholeName = false, others, naming = "existing", onEnd } = props;
  const box = useRef<HTMLInputElement>(null);
  const messageId = useId();
  const [value, setValue] = useState(name);
  // A new name is checked unless blank (making nothing); a rename, once changed.
  const unchecked = naming === "new" ? value.trim() === "" : value === name;
  const checked = unchecked ? undefined : checkEntryName(value, others);
  const problem = checked?._tag === "Err" ? checked.error : undefined;

  useEffect(() => {
    const input = box.current;
    if (input === null) return;
    input.focus();
    input.setSelectionRange(0, wholeName ? name.length : splitExtension(name)[0].length);
  }, [name, wholeName]);

  const { boxProps } = useInPlaceBox({
    canEnter: problem === undefined,
    onEnd: (how) => {
      // Leaving a box naming something new makes nothing.
      const unchanged = how === "escape" || (how === "blur" && naming === "new");
      const kept = onEnd(
        unchanged || checked === undefined || checked._tag === "Err" ? undefined : value,
        how !== "blur",
      );
      return kept?.then((done) => {
        if (!done) box.current?.focus();
        return done;
      });
    },
  });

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
        {...boxProps}
      />
      {problem !== undefined && (
        <p id={messageId} className="file-tree-rename-problem">
          {problemText(problem)}
        </p>
      )}
    </div>
  );
};
