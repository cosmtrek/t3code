import { StackActions, useNavigation } from "@react-navigation/native";
import { resolveMobileSideThreadPresentation } from "@t3tools/client-runtime/side-thread";

import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../../features/layout/AdaptiveWorkspaceLayout";

export type BotNotebookParams = {
  readonly environmentId: string;
  readonly botId: string;
};

export function useOpenBotNotebook() {
  const navigation = useNavigation();
  const { showInspector } = useAdaptiveWorkspaceLayout();
  const { fileInspector } = useWorkspacePaneState();
  return (params: BotNotebookParams, registerInspector: () => void) => {
    const presentation = resolveMobileSideThreadPresentation({
      inspectorAvailable: fileInspector.supported,
    });
    if (presentation === "inspector") {
      registerInspector();
      showInspector();
    } else {
      navigation.dispatch(StackActions.push("BotNotebook", params));
    }
  };
}
