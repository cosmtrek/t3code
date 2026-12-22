import type { NavigationState, PartialState } from "@react-navigation/native";

export function createLocalExitScanner(scan: () => Promise<void>) {
  let pending: Promise<void> | undefined;
  return {
    started: () => pending !== undefined,
    run(force: boolean) {
      if (!pending || force)
        pending = Promise.resolve()
          .then(scan)
          .catch(() => undefined);
      return pending;
    },
  };
}

export function activeRouteName(
  state: NavigationState | PartialState<NavigationState> | undefined,
) {
  const names: string[] = [];
  while (state) {
    const route = state.routes[state.index ?? state.routes.length - 1];
    if (!route) break;
    names.push(route.name);
    state = route.state;
  }
  return names.length > 0 ? names.join(" > ") : null;
}
