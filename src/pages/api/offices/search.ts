import type { APIRoute } from "astro";
import { db } from "@db/index";
import { offices, provinces } from "@db/schema";
import { eq, like, or, sql } from "drizzle-orm";
import { jsonResponse, sanitizeError } from "@lib/apiResponse";
import { requireSession } from "@lib/rbac-middleware";
import { normalizeSearchValue, rankSearch } from "@lib/clientSearch";

const RESULT_LIMIT = 8;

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

    const matched = await db
      .select({
        code: offices.code,
        name: offices.name,
        address: offices.address,
        provinceName: provinces.name,
      })
      .from(offices)
      .leftJoin(provinces, eq(offices.provinceCode, provinces.code))
      .where(
        or(
          like(offices.searchableText, `%${normalized}%`),
          like(sql`lower(${offices.code})`, `%${normalized}%`),
          like(sql`lower(${offices.name})`, `%${normalized}%`),
        ),
      )
      .all();

    const rows = matched
      .map((row) => ({
        row,
        score: rankSearch(q, [row.code, row.name, row.address ?? ""]) ?? -1,
      }))
      .sort(
        (a, b) =>
          b.score - a.score || a.row.name.localeCompare(b.row.name, "es-AR"),
      )
      .slice(0, RESULT_LIMIT)
      .map((entry) => entry.row);

    return jsonResponse(
      {
        results: rows.map((row) => ({
          code: row.code,
          name: row.name,
          address: row.address ?? "",
          province: row.provinceName ?? "",
        })),
      },
      200,
      "private, max-age=30",
    );
  } catch (error) {
    console.error("[OfficeSearch] Error:", error);
    return jsonResponse({ error: sanitizeError(error) }, 500);
  }
};
