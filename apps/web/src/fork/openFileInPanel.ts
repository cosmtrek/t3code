import { createContext } from "react";

/**
 * Opens a chat file link where the user can see it when the thread's own right panel is not on
 * screen, such as a thread embedded in a bot's panel. Paths arrive absolute.
 */
export const OpenFileInPanelContext = createContext<((path: string, line?: number) => void) | null>(
  null,
);
