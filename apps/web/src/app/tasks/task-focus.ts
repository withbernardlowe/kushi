import { focusAndShow, hasFocusOnScreen } from "../shell/page-focus.ts";
import { taskCheckId } from "./task-check.tsx";

/** The box of the task after the task `id` on the page, or of the one before: what takes the focus once its row is gone. */
export const boxBeside = (id: string): Element | undefined => {
  const boxes = Array.from(document.querySelectorAll(".task-check"));
  const at = boxes.findIndex((box) => box.id === taskCheckId(id));
  return boxes[at + 1] ?? boxes[at - 1];
};

/** Puts the focus on `target`, or on the page's heading when that is gone, if what had it is gone. */
export const focusOnTasks = (target: Element | null | undefined): void => {
  if (hasFocusOnScreen()) return;
  const heading = document.querySelector(".task-page h1");
  const element = target?.isConnected === true ? target : heading;
  if (element instanceof HTMLElement) focusAndShow(element);
};
