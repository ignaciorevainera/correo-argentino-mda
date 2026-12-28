import type { APIRoute } from "astro";
import { db } from "@db/index";
import { terminals, offices } from "@db/schema";
import { eq, like, or, sql } from "drizzle-orm";
import { jsonResponse, sanitizeError } from "@lib/apiResponse";
import { requireSession } from "@lib/rbac-middleware";
import { normalizeSearchValue, rankSearch } from "@lib/clientSearch";

const RESULT_LIMIT = 8;
const ONLINE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Umbral compartido con el inventario: contacto dentro de 24 h = online. */
const statusThreshold = (): string =>
  new Date(Date.now() - ONLINE_WINDOW_MS)
    .toISOString()
    .replace("T", " ")
    .substring(0, 19);

export const GET: APIRoute = async ({ request, locals }) => {
  const denied = await requireSession(locals);
  if (denied) return denied;

  try {
    const url = new URL(request.url);
    const q = url.searchParams.get("q")?.trim() ?? "";

    if (q.length < 2) {
      return jsonResponse({ results: [] });
    }

    const normalized = normalizeSearchValue(q)
      .replace(/[%_\\]/g, "")
      .trim();

    if (normalized.length < 2) {
      return jsonResponse({ results: [] });
    }

    const threshold = statusThreshold();

    const matched = await db
      .select({
        id: terminals.id,
        hostname: terminals.hostname,
        ip: terminals.ipAddress,
        nis: terminals.nis,
        lastContact: terminals.lastContact,
        officeName: offices.name,
      })
      .from(terminals)
      .leftJoin(offices, eq(terminals.nis, offices.code))
      .where(
        or(
          like(terminals.searchableText, `%${normalized}%`),
          like(sql`lower(${terminals.hostname})`, `%${normalized}%`),
          like(terminals.ipAddress, `%${normalized}%`),
        ),
      )
      .all();

    const rows = matched
      .map((row) => ({
        row,
        score: rankSearch(q, [row.hostname, row.ip ?? "", row.nis ?? ""]) ?? -1,
      }))
      .sort(
        (a, b) =>
          b.score - a.score || a.row.hostname.localeCompare(b.row.hostname),
      )
      .slice(0, RESULT_LIMIT)
      .map((entry) => entry.row);

    return jsonResponse(
      {
        results: rows.map((row) => ({
          id: row.id,
          hostname: row.hostname,
          ip: row.ip ?? "",
          nis: row.nis ?? "",
          officeName: row.officeName ?? null,
          status: row.lastContact && row.lastContact >= threshold
            ? "online"
            : "offline",
        })),
      },
      200,
      "private, max-age=30",
    );
  } catch (error) {
    console.error("[TerminalSearch] Error:", error);
    return jsonResponse({ error: sanitizeError(error) }, 500);
  }
};
