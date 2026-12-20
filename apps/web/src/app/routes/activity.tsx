import { createFileRoute, Navigate } from "@tanstack/react-router";
import { remoteOf } from "../../adapters/remote-vault.ts";
import { ActivityLog } from "../activity/activity-log.tsx";
import { useVault } from "../vault/vault-context.ts";

/**
 * The activity log (活動紀錄) of the vault open, in the main area. A vault
 * on this computer has none: the address goes back to `/`.
 */
const Activity = () => {
  const vault = useVault();
  const { clock } = Route.useRouteContext();
  const read = remoteOf(vault)?.activity;
  if (read === undefined) return <Navigate to="/" replace />;
  return <ActivityLog vaultName={vault.name} read={read} now={clock.now} />;
};

export const Route = createFileRoute("/activity")({ component: Activity });
