// JSON with comments, as wrangler.jsonc is written: read by the deploy
// wizard (scripts/self-host) and the CI setup wizard (scripts/setup-cloudflare).

/** JSON with comments and trailing commas, as in wrangler.jsonc. Throws on anything else. */
export const parseJsonc = (source: string): unknown => {
  let json = "";
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    if (char === '"') {
      const start = i;
      i++;
      while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
      i++;
      json += source.slice(start, i);
    } else if (char === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (char === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
    } else {
      json += char;
      i++;
    }
  }
  return JSON.parse(json.replace(/,(\s*[}\]])/g, "$1"));
};
