// Icons used in more than one part of the app (Icons in docs/design-system.md).

/** ⋯: three dots, 16px, in the text colour (Icons in docs/design-system.md). */
export const MoreIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <circle cx="3.5" cy="8" r="1.25" />
    <circle cx="8" cy="8" r="1.25" />
    <circle cx="12.5" cy="8" r="1.25" />
  </svg>
);

/** A magnifying glass, 14px in the sidebar, larger in the phone layout (Icons in docs/design-system.md). */
export const SearchIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <circle cx="7" cy="7" r="4.25" strokeWidth="1.5" />
    <path d="m10.25 10.25 3.25 3.25" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

/** A box with a check in it: tasks (任務), 14px in the sidebar (Icons in docs/design-system.md). */
export const TasksIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" strokeWidth="1.5" />
    <path d="m5.5 8 2 2L11 6" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** A calendar: the day of a new task, 14px (Icons in docs/design-system.md). */
export const CalendarIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" strokeWidth="1.5" />
    <path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

/** ＋, 14px in the sidebar, larger in the phone layout (Icons in docs/design-system.md). */
export const PlusIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path d="M8 3v10M3 8h10" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

/** ‹, 14px in the sidebar, larger in the phone layout (Icons in docs/design-system.md). */
export const BackIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="M10 3.5 5.5 8l4.5 4.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** ⌄: a chevron pointing down, 14px in the sidebar (Icons in docs/design-system.md). */
export const ChevronDownIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="M4.5 6.5 8 10l3.5-3.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** A folder: before its name in the phone layout, and for browsing them (Icons in docs/design-system.md). */
export const FolderIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path d="M2 12.5v-9h4L7.5 5.5H14v7z" strokeWidth="1.25" strokeLinejoin="round" />
  </svg>
);

/** ›, before a folder in the file tree (turned down when it is open), and after the name of one that can be gone down into (Icons in docs/design-system.md). */
export const ChevronRightIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="m6 3.5 4.5 4.5L6 12.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
