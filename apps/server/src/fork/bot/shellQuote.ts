/** Quotes a word for a POSIX shell; the state folder may hold spaces (`Application Support`). */
export const shellQuote = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
