import { useState } from "react";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { NoticeArea } from "../notice/notice-area.tsx";
import { createNotices } from "../notice/notices.ts";
import { useCommandShortcuts } from "../shell/commands.ts";

/** Where no vault is open yet: 新增任務's shortcut says that one is needed. */
export const NewTaskNeedsVault = (props: { readonly clock: Clock }) => {
  const [notices] = useState(() => createNotices(props.clock));
  useCommandShortcuts({
    newTask: () =>
      notices.show({
        key: "new-task-needs-vault",
        tone: "info",
        text: "打開筆記庫之後才能新增任務。",
      }),
  });
  return <NoticeArea notices={notices} immersed={false} />;
};
