// The reading check's pages (bench/check-set.mjs, ADR 0033), each set pinned to the commit that
// holds it in the repository (the branch check-sets/<name>, which holds nothing else). The app
// fetches them from GitHub at that commit and checks every file's hash, so every run of every model
// reads the same pages.
export const BASE = "https://raw.githubusercontent.com/gywreb/gytakusub/";

export const SETS = {
  "reading-1": {
    commit: "34530b9d560c7cdf804b45412109709d5d978747",
    sha256: "49fa373780ed98e1a5e3db0a2b5fa11c23d471883615257e66028297abaf26ec", // set.json's
    pages: 150, lines: 1124, bytes: 59982317, // the pages' images
  },
};
export const DEFAULT_SET = "reading-1";

/** Where a file of set `name` is fetched from. */
export const setUrl = (name, file) => `${BASE}${SETS[name].commit}/${name}/${file}`;
