import assert from "node:assert/strict";

const RIDING = /^(Archive|Git gc)\b/;

const twice = (row: string) => {
  const words = row.split(" ");
  return words.some((_, at) => {
    for (let size = 1; at + 2 * size <= words.length; size += 1) {
      const first = words.slice(at, at + size).join(" ");
      if (first.length > 3 && first === words.slice(at + size, at + 2 * size).join(" "))
        return true;
    }
    return false;
  });
};

export const assertRepoRows = (owner: string, rows: ReadonlyArray<string>) => {
  for (const row of rows) {
    assert.doesNotMatch(row, RIDING, `${owner} has no row of its own for "${row}"`);
    assert.ok(!twice(row), `${owner}'s row says a name twice: "${row}"`);
  }
};
