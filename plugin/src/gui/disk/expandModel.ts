export const PAGE = 20;

// The open keys after a click on `key`: it opens, or closes when it was open.
export const toggleOpen = <K>(open: ReadonlySet<K>, key: K): ReadonlySet<K> => {
  const next = new Set(open);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
};

export interface Page<T> {
  readonly shown: ReadonlyArray<T>;
  // Rows past the limit.
  readonly hidden: number;
  // What "Show N more" reveals: the next page, or what is left of it.
  readonly more: number;
}

// The first `limit` rows and what is left.
export const pageOf = <T>(rows: ReadonlyArray<T>, limit: number): Page<T> => {
  const shown = rows.slice(0, Math.max(0, limit));
  const hidden = rows.length - shown.length;
  return { shown, hidden, more: Math.min(hidden, PAGE) };
};

// The limit after "Show N more".
export const nextLimit = (limit: number) => limit + PAGE;
