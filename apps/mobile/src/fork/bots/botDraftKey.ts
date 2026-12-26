import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export function botDraftKey(environmentId: EnvironmentId, botId: string): string {
  return `${environmentId}:bot-${encodeURIComponent(JSON.stringify(botId))}`;
}
