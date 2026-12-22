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
export const ChevronIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="M4.5 6.5 8 10l3.5-3.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
