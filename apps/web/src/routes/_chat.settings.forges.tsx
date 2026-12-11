import { createFileRoute } from "@tanstack/react-router";

import { ForgesSettingsPanel } from "../fork/forges/ForgesSettingsPanel";

export const Route = createFileRoute("/_chat/settings/forges")({
  component: ForgesSettingsPanel,
});
