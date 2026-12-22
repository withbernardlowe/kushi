/** Driving a delete from the file tree in tests: the menu, the key and the dialog. */
import { expect } from "vitest";
import { page, userEvent } from "vitest/browser";
import { platform } from "../editor/view/index.ts";

/** The open dialog: the one asking before a delete. */
export const dialog = () => page.getByRole("dialog");

/** The button of the dialog named `name`: 刪除 or 取消. */
export const dialogButton = (name: "刪除" | "取消") =>
  dialog().getByRole("button", { name, exact: true });

/** Opens the menu (右鍵選單) of the file tree's row named `name`. */
export const openMenu = (name: string) =>
  // Forced: a file that is not a note is aria-disabled, which Playwright takes for not clickable.
  userEvent.click(page.getByRole("treeitem", { name, exact: true }), {
    button: "right",
    force: true,
  });

/** 刪除 in the open menu. */
export const deleteItem = () => page.getByRole("menuitem", { name: /^刪除/u });

/** Opens the dialog for the file or folder of the row named `name`, from its menu. */
export const askToDelete = async (name: string): Promise<void> => {
  await openMenu(name);
  await userEvent.click(deleteItem());
  await expect.element(dialog()).toBeVisible();
};

/** Deletes the file or folder of the row named `name`, from its menu, confirming it. */
export const deleteEntry = async (name: string): Promise<void> => {
  await askToDelete(name);
  await userEvent.click(dialogButton("刪除"));
};

/** Delete, or ⌘⌫ on Apple platforms. */
export const pressDelete = () =>
  userEvent.keyboard(platform() === "apple" ? "{Meta>}{Backspace}{/Meta}" : "{Delete}");

/** The path of the focused row of the file tree. */
export const focusedRow = (): string | undefined => {
  const element = document.activeElement;
  return element instanceof HTMLElement ? element.dataset["entryPath"] : undefined;
};
