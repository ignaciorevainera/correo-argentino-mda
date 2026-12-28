import type { APIRoute } from "astro";
import { requireSession } from "@lib/rbac-middleware";
import { logAdminFromAstro } from "@lib/auditLogger";
import { jsonResponse, jsonError, sanitizeError } from "@lib/apiResponse";
import { forceRefreshYtdRequests } from "@lib/invgate/ytdRequests";

export const POST: APIRoute = async ({ locals }) => {
  const denied = await requireSession(locals);
  if (denied) return denied;

  try {
    const result = await forceRefreshYtdRequests();
    if (!result.ok) {
      return jsonError(
        result.error || "No se pudo actualizar desde InvGate",
        502,
      );
    }

    if (locals.user?.role === "admin") {
      await logAdminFromAstro(
        locals,
        "Actualizó manualmente las métricas de solicitudes (12 meses)",
      );
    }
    return jsonResponse({
      ok: true,
      fetchedAt: result.report?.fetchedAt,
      message: "Métricas de solicitudes actualizadas exitosamente",
    });
  } catch (error) {
    return jsonError(sanitizeError(error), 500);
  }
};
