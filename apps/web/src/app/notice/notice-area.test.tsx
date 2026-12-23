import { act } from "react";
import { userEvent } from "vitest/browser";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { NoticeArea } from "./notice-area.tsx";
import { createNotices, type Notices } from "./notices.ts";

const unmounts: (() => void)[] = [];

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  document.body.replaceChildren();
});

const renderNotices = (notices: Notices, immersed: boolean) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (now: boolean) =>
    act(() => root.render(<NoticeArea notices={notices} immersed={now} />));
  render(immersed);
  unmounts.push(() => act(() => root.unmount()));
  return { immersed: render };
};

const shownTexts = () =>
  Array.from(document.querySelectorAll(".notice-text"), (text) => text.textContent);

const conflict = { key: "kept-both", tone: "info", text: "「a」在別的地方被改過。" } as const;
const failure = { key: "failed", tone: "danger", text: "「b」沒有存進去。" } as const;
const gone = { key: "gone", tone: "warn", text: "「c」已經不在原來的位置。" } as const;

describe("notices", () => {
  test("show both kinds when not immersed", () => {
    const notices = createNotices(createManualClock());
    renderNotices(notices, false);
    act(() => {
      notices.show(conflict);
      notices.show(failure);
    });
    expect(shownTexts()).toEqual(["「a」在別的地方被改過。", "「b」沒有存進去。"]);
  });

  test("while immersed, only danger notices show", () => {
    const notices = createNotices(createManualClock());
    renderNotices(notices, true);
    act(() => {
      notices.show(conflict);
      notices.show(failure);
    });
    expect(shownTexts()).toEqual(["「b」沒有存進去。"]);
  });

  test("an info notice that came while immersed shows once immersion ends, for its few seconds", () => {
    const clock = createManualClock();
    const notices = createNotices(clock);
    const view = renderNotices(notices, true);
    act(() => notices.show(conflict));
    act(() => clock.advance(60_000));
    view.immersed(false);
    expect(shownTexts()).toEqual(["「a」在別的地方被改過。"]);
    act(() => clock.advance(60_000));
    expect(shownTexts()).toEqual([]);
  });

  test("an info notice goes after a few seconds; a danger notice stays until dismissed", () => {
    const clock = createManualClock();
    const notices = createNotices(clock);
    renderNotices(notices, false);
    act(() => {
      notices.show(conflict);
      notices.show(failure);
    });
    act(() => clock.advance(60_000));
    expect(shownTexts()).toEqual(["「b」沒有存進去。"]);
    act(() => notices.dismiss("failed"));
    expect(shownTexts()).toEqual([]);
  });

  test("are announced from a status region that is always there, without taking focus", () => {
    const notices = createNotices(createManualClock());
    renderNotices(notices, false);
    const input = document.createElement("textarea");
    document.body.append(input);
    input.focus();
    const region = document.querySelector('[role="status"]');
    expect(region?.getAttribute("aria-label")).toBe("通知");
    act(() => notices.show({ ...failure, actions: [{ label: "再試一次", run: () => undefined }] }));
    expect(region?.textContent).toBe("「b」沒有存進去。再試一次");
    expect(document.activeElement).toBe(input);
  });

  test("a warn notice shows while immersed and stays until dismissed", () => {
    const clock = createManualClock();
    const notices = createNotices(clock);
    renderNotices(notices, true);
    act(() => notices.show(gone));
    act(() => clock.advance(60_000));
    expect(shownTexts()).toEqual(["「c」已經不在原來的位置。"]);
    act(() => notices.dismiss("gone"));
    expect(shownTexts()).toEqual([]);
  });

  describe("an info notice with something to press", () => {
    const deleted = {
      key: "deleted",
      tone: "info",
      text: "已刪除「d」",
      actions: [{ label: "復原", run: () => undefined }],
    } as const;
    const button = () => document.querySelector<HTMLButtonElement>(".notice button");

    test("stays longer, so that it can be reached", () => {
      const clock = createManualClock();
      const notices = createNotices(clock);
      renderNotices(notices, false);
      act(() => notices.show(deleted));
      act(() => clock.advance(19_000));
      expect(shownTexts()).toEqual(["已刪除「d」"]);
      act(() => clock.advance(1_000));
      expect(shownTexts()).toEqual([]);
    });

    test("does not go while the focus is in it, and has its time again after that", () => {
      const clock = createManualClock();
      const notices = createNotices(clock);
      renderNotices(notices, false);
      act(() => notices.show(deleted));
      act(() => button()?.focus());
      act(() => clock.advance(60_000));
      expect(document.activeElement).toBe(button());
      act(() => button()?.blur());
      act(() => clock.advance(19_000));
      expect(shownTexts()).toEqual(["已刪除「d」"]);
      act(() => clock.advance(1_000));
      expect(shownTexts()).toEqual([]);
    });

    test("nor while the mouse is on it", async () => {
      const clock = createManualClock();
      const notices = createNotices(clock);
      renderNotices(notices, false);
      act(() => notices.show(deleted));
      const elsewhere = document.createElement("button");
      elsewhere.style.cssText = "position: fixed; inset: 200px auto auto 0";
      document.body.append(elsewhere);
      await userEvent.hover(document.querySelector(".notice-text") ?? document.body);
      act(() => clock.advance(60_000));
      expect(shownTexts()).toEqual(["已刪除「d」"]);
      await userEvent.hover(elsewhere);
      act(() => clock.advance(20_000));
      expect(shownTexts()).toEqual([]);
    });

    test("does not run out behind immersion that began while it showed", () => {
      const clock = createManualClock();
      const notices = createNotices(clock);
      const view = renderNotices(notices, false);
      act(() => notices.show(deleted));
      view.immersed(true);
      act(() => clock.advance(60_000));
      expect(shownTexts()).toEqual([]);
      view.immersed(false);
      expect(shownTexts()).toEqual(["已刪除「d」"]);
      act(() => clock.advance(20_000));
      expect(shownTexts()).toEqual([]);
    });
  });

  test("offers each of a notice's actions as a button, in order", () => {
    const notices = createNotices(createManualClock());
    renderNotices(notices, false);
    const ran: string[] = [];
    act(() =>
      notices.show({
        ...gone,
        actions: [
          { label: "存回原處", run: () => ran.push("存回原處") },
          { label: "關閉", run: () => ran.push("關閉") },
        ],
      }),
    );
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".notice button"));
    expect(buttons.map((button) => button.textContent)).toEqual(["存回原處", "關閉"]);
    act(() => buttons.forEach((button) => button.click()));
    expect(ran).toEqual(["存回原處", "關閉"]);
  });

  test("lists a notice's notes under its text, each a button that opens it", () => {
    const notices = createNotices(createManualClock());
    renderNotices(notices, false);
    const opened: string[] = [];
    act(() =>
      notices.show({
        ...gone,
        notes: [
          { label: "週一", run: () => opened.push("週一") },
          { label: "寫作", run: () => opened.push("寫作") },
        ],
        actions: [{ label: "關閉", run: () => undefined }],
      }),
    );
    const listed = Array.from(document.querySelectorAll<HTMLButtonElement>(".notice li button"));
    expect(listed.map((button) => button.textContent)).toEqual(["週一", "寫作"]);
    act(() => listed.forEach((button) => button.click()));
    expect(opened).toEqual(["週一", "寫作"]);
  });
});
