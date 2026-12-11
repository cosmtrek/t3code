import type { ForgeConfig, ForgeListing } from "@t3tools/fork-client/forges/admin";
import { ForkApiError } from "@t3tools/fork-client/http";

export const SIMULATIONS = [
  ["open", "Open"],
  ["pending", "Checks pending"],
  ["passing", "Checks passing"],
  ["incomplete", "Checks incomplete"],
  ["closed", "Closed"],
  ["merged", "Merged"],
  ["unknown", "State unknown"],
  ["rate-limited", "Rate limited"],
  ["unavailable", "Unavailable"],
] as const;

export function forgeName(entry: ForgeListing): string {
  return (
    entry.probe?.descriptor?.label ??
    (entry.forge.kind === "example" ? "Example Forge" : entry.forge.id)
  );
}

export function forgeErrorMessage(error: unknown): string {
  if (error instanceof ForkApiError) {
    if (error.code === "managed")
      return "This environment's managed policy locks Forge configuration.";
    if (error.status === 403) return "Your session does not have permission to manage forges.";
    if (error.status === 404)
      return "This environment's server does not support this Forge request.";
    return error.message;
  }
  return "The Forge request failed.";
}

export function prepareForge(
  id: string,
  command: string,
  argsInput: string,
  enabled: boolean,
): { readonly forge: ForgeConfig } | { readonly error: string } {
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/u.test(id) || id === "example") {
    return {
      error:
        "Use an instance ID with lowercase letters, numbers, or hyphens. The ID example is reserved.",
    };
  }
  if (command.trim().length === 0)
    return { error: "Enter the adapter's absolute executable path." };
  try {
    const args: unknown = JSON.parse(argsInput);
    if (Array.isArray(args) && args.every((arg): arg is string => typeof arg === "string")) {
      return { forge: { id, kind: "stdio", command, args, enabled } };
    }
  } catch {}
  return { error: "Enter the arguments as a JSON array of strings." };
}
