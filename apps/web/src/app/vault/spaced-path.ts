/** `path`, or a piece of one, as the app writes it where there is room: `專案/搬家` → `專案 / 搬家`. */
export const spacedPath = (path: string): string => path.replaceAll("/", " / ");
