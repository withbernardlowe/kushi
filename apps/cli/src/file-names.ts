// Names a file system cannot hold. Only the CLI cares: the app and the server
// allow any name, so a vault may hold names that Windows, say, refuses.

// oxlint-disable-next-line no-control-regex -- Windows refuses control characters in names
const WINDOWS_FORBIDDEN = /[<>:"|?*\u0000-\u001f]/u;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/iu;
/** Most file systems cap a name at 255 bytes. */
const MAX_NAME_BYTES = 255;

/** Why `name` cannot be a file or folder name on `platform`, or undefined when it can. */
const nameProblem = (name: string, platform: string): string | undefined => {
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return "名稱超過 255 bytes";
  if (platform !== "win32") return undefined;
  if (WINDOWS_FORBIDDEN.test(name)) return 'Windows 不允許名稱裡有 < > : " | ? * 或控制字元';
  if (WINDOWS_RESERVED.test(name)) return "這是 Windows 保留的名稱";
  if (/[. ]$/u.test(name)) return "Windows 不允許名稱以點或空白結尾";
  return undefined;
};

/** Why the path cannot exist on `platform` (one of its names cannot), or undefined. */
export const pathProblem = (path: string, platform: string): string | undefined => {
  for (const name of path.split("/")) {
    const problem = nameProblem(name, platform);
    if (problem !== undefined) return problem;
  }
  return undefined;
};
