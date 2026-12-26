import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";

const postingDraftKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive);
export const postingAtom = Atom.family((key: string) =>
  Atom.map(postingDraftKeysAtom, (keys) => keys.has(key)),
);

export function setPosting(key: string, posting: boolean) {
  appAtomRegistry.update(postingDraftKeysAtom, (keys) => {
    const next = new Set(keys);
    if (posting) next.add(key);
    else next.delete(key);
    return next;
  });
}
