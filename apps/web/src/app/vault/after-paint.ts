/**
 * Runs `run` once what is on the page now has been laid out and painted, for
 * telling how long that took; a page not in sight paints nothing, so then at
 * once. Gives what runs it without waiting any longer, if it has not run.
 */
export const afterPaint = (run: () => void): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  let over = false;
  const finish = () => {
    if (over) return;
    over = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", finish);
    run();
  };
  if (document.visibilityState === "hidden") {
    finish();
    return finish;
  }
  document.addEventListener("visibilitychange", finish);
  frame = requestAnimationFrame(() => {
    // Frame callbacks come before the layout and paint; a task comes after them.
    timer = setTimeout(finish);
  });
  return finish;
};
