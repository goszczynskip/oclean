// Quoted strings and attribute brackets are skipped, so `[aria-label="a.b"]` is no class, and
// `:nth-child(0.5)` neither.
const isNameStart = (char: string | undefined) =>
  char !== undefined && (char === "_" || char === "-" || /\p{L}/u.test(char));

const skipQuoted = (text: string, start: number) => {
  const quote = text[start];
  let at = start + 1;
  while (at < text.length && text[at] !== quote) at += text[at] === "\\" ? 2 : 1;
  return at + 1;
};

// The index after an attribute selector starting at `[`, and whether it
// names the `class` attribute.
const attribute = (text: string, start: number) => {
  let at = start + 1;
  while (at < text.length && text[at] !== "]") {
    at = text[at] === '"' || text[at] === "'" ? skipQuoted(text, at) : at + 1;
  }
  const name = text
    .slice(start + 1, at)
    .trim()
    .split(/[~|^$*!=\s]/u)[0];
  return { end: at + 1, isClass: name === "class" };
};

export const selectsByClass = (selector: string): boolean => {
  let at = 0;
  while (at < selector.length) {
    const char = selector[at];
    if (char === '"' || char === "'") {
      at = skipQuoted(selector, at);
    } else if (char === "[") {
      const found = attribute(selector, at);
      if (found.isClass) return true;
      at = found.end;
    } else if (char === "." && isNameStart(selector[at + 1])) {
      return true;
    } else {
      at += 1;
    }
  }
  return false;
};
