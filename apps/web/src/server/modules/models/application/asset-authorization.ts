import { requirePermission, type CurrentAccess, type Scope } from "../../access/public";
import { reject } from "../../../platform/errors";

export type AssetPurpose =
  | "dashboard_read"
  | "dashboard_write"
  | "dashboard_refresh"
  | "report_read"
  | "plugin_learned_admin";

/** Keep interactive and scheduled reads/writes on the same workspace grants. */
export function requireAssetPermission(
  purpose: string | undefined,
  access: CurrentAccess,
  scope: Scope,
  platformAdmin: boolean,
) {
  switch (purpose) {
    case "dashboard_write":
    case "dashboard_refresh":
      requirePermission(access, "module.analysis", scope);
      requirePermission(access, "module.boards", scope);
      return true;
    case "dashboard_read":
      requirePermission(access, "module.boards", scope);
      return true;
    case "report_read":
      requirePermission(access, "module.reports", scope);
      return true;
    case "plugin_use":
      requirePermission(access, "module.plugins", scope);
      return true;
    case "plugin_learned_admin":
      if (!platformAdmin && (access.role !== "admin" || !access.memberId)) reject("forbidden");
      return true;
    default:
      return false;
  }
}
