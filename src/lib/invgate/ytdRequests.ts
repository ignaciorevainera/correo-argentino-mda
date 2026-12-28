import { parse as parseCsv } from "csv-parse/sync";
import { invgateGet } from "@lib/invgateClient";
import { getServerEnv } from "@lib/invgate/automation/env";
import {
  readPersistedCache,
  writePersistedCache,
  deletePersistedCache,
} from "@lib/invgate/cache";

const DETAILS_BY_VIEW_ENDPOINT = "incidents.details.by.view";
const MAX_PAGES = 50;
export const YTD_SCHEMA_VERSION = 5;
export const ROLLING_WINDOW_MONTHS = 12;
const YTD_REPORT_CACHE_KEY = "ytd:requests:v5";
const YTD_MAJOR_CACHE_KEY = "ytd:major-incidents:v2";
const PERSISTED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RETRY_BACKOFF_MS = 30 * 60 * 1000;
const ART_OFFSET_MS = -3 * 60 * 60 * 1000;
export const YTD_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const MONTH_LABELS = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
] as const;

export interface ViewColumnMeta {
  id: string;
  label: string;
}

export interface MonthWindowSlot {
  key: string;
  year: number;
  month: number;
  label: string;
  fullLabel: string;
}

export interface MonthlyBreakdownItem {
  key: string;
  year: number;
  month: number;
  label: string;
  fullLabel: string;
  count: number;
  sharePercent: number;
  cumulativeAvg: number;
  diffFromAvg: number | null;
  isPartial: boolean;
}

export interface SourceBreakdownItem {
  source: string;
  count: number;
  closedCount?: number;
  monthlyAverage: number;
  sharePercent: number;
}

export interface CurrentMonthProjection {
  month: number;
  label: string;
  dayOfMonth: number;
  daysInMonth: number;
  currentCount: number;
  projectedCount: number;
  diffFromAvg: number;
}

export interface ChannelTrendMonth {
  key: string;
  year: number;
  month: number;
  label: string;
  total: number;
}

export interface ChannelTrendSeries {
  source: string;
  counts: number[];
  total: number;
  monthlyAverage: number;
  slopePerMonth: number | null;
  monthlyRatePercent: number | null;
  deltaPercent: number | null;
  vsPrevMonthPercent: number | null;
  direction: "up" | "down" | "flat";
}

export interface ChannelTrend6m {
  months: ChannelTrendMonth[];
  series: ChannelTrendSeries[];
  hasFullWindow: boolean;
}

export interface YtdRequestsSummary {
  year: number;
  windowStartKey: string;
  windowEndKey: string;
  windowLabel: string;
  hasFullWindow: boolean;
  monthsElapsed: number;
  closedMonthsCount: number;
  closedTotalYtd: number;
  totalYtd: number;
  monthlyAverage: number;
  currentMonthProjection: CurrentMonthProjection | null;
  hasDateBreakdown: boolean;
  monthlyBreakdown: MonthlyBreakdownItem[];
  hasSourceBreakdown: boolean;
  sourceBreakdown: SourceBreakdownItem[];
  channelTrend6m: ChannelTrend6m;
}

export interface MajorIncidentItem {
  id: number;
  subject: string;
  status: string;
  category: string;
  createdAt: string;
  key: string;
  year: number;
  month: number;
}

export interface MajorIncidentsPeakReport {
  configured: boolean;
  viewId: number | null;
  totalWindow: number;
  peakMonth: {
    key: string;
    year: number;
    month: number;
    label: string;
    fullLabel: string;
    count: number;
  } | null;
  peakIncidents: MajorIncidentItem[];
  errorMessage?: string;
}

export interface SignificantPeakMonth {
  key: string;
  year: number;
  month: number;
  label: string;
  fullLabel: string;
  count: number;
  baselineAvg: number;
  percentAboveAvg: number;
}

export interface YtdRequestsReport {
  configured: boolean;
  viewId: number | null;
  sourceType: "export" | "view" | "none";
  dataSource: "invgate" | "unconfigured" | "error";
  errorMessage?: string;
  fetchedAt: string;
  summary: YtdRequestsSummary;
}

interface InvgateViewDetailsResponse {
  status: "OK" | "ERROR";
  info?: string;
  metadata?: ViewColumnMeta[];
  data?: Record<string, unknown>[];
  next_page_key?: string | null;
}

export interface ClosedMonthsSnapshot {
  windowEndKey: string;
  hasFullClosedWindow: boolean;
  windowCountsByMonth: Record<string, number>;
  countsBySource: Record<string, number>;
  closedWindowCountsByMonthAndSource: Record<string, Record<string, number>>;
}

interface PersistedYtdReport {
  schemaVersion?: number;
  report: YtdRequestsReport;
  exportFingerprint: string | null;
  closedSnapshot: ClosedMonthsSnapshot | null;
  refreshAfterMs: number;
}

export function formatMonthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function getMonthKey(date = new Date()): string {
  return formatMonthKey(date.getFullYear(), date.getMonth() + 1);
}

export function getRollingMonthWindows(
  now = new Date(),
  count = ROLLING_WINDOW_MONTHS,
): MonthWindowSlot[] {
  const currentYear = now.getFullYear();
  const baseYear = now.getFullYear();
  const baseMonth = now.getMonth(); // 0-indexed
  const slots: MonthWindowSlot[] = [];

  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const d = new Date(baseYear, baseMonth - offset, 1);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const key = formatMonthKey(y, m);
    const shortMonth = MONTH_LABELS[m - 1] ?? `M${m}`;
    const label = y === currentYear ? shortMonth : `${shortMonth} ${String(y).slice(-2)}`;
    const fullLabel = `${shortMonth} ${y}`;
    slots.push({ key, year: y, month: m, label, fullLabel });
  }
  return slots;
}

function getRollingMonthWindowsFromEndKey(
  windowEndKey: string,
  count = ROLLING_WINDOW_MONTHS,
): MonthWindowSlot[] {
  const match = windowEndKey.match(/^(\d{4})-(\d{2})$/);
  if (!match) return getRollingMonthWindows(new Date(), count);
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return getRollingMonthWindows(new Date(), count);
  return getRollingMonthWindows(new Date(year, month - 1, 1), count);
}

function formatWindowLabel(
  first: MonthWindowSlot,
  last: MonthWindowSlot,
): string {
  if (first.key === last.key) return first.fullLabel;
  if (first.year === last.year) {
    const firstMonth = MONTH_LABELS[first.month - 1] ?? `M${first.month}`;
    const lastMonth = MONTH_LABELS[last.month - 1] ?? `M${last.month}`;
    return `${firstMonth} – ${lastMonth} ${last.year}`;
  }
  return `${first.fullLabel} – ${last.fullLabel}`;
}

export function isValidPersistedReport(
  envelope: PersistedYtdReport | null | undefined,
  currentWindowEndKey: string,
): envelope is PersistedYtdReport {
  const summary = envelope?.report?.summary;
  return Boolean(
    envelope &&
      envelope.schemaVersion === YTD_SCHEMA_VERSION &&
      envelope.report?.dataSource === "invgate" &&
      summary &&
      summary.windowEndKey === currentWindowEndKey &&
      typeof summary.closedMonthsCount === "number" &&
      typeof summary.hasFullWindow === "boolean" &&
      summary.channelTrend6m &&
      Array.isArray(summary.channelTrend6m.months) &&
      Array.isArray(summary.channelTrend6m.series),
  );
}

interface PersistedMajorIncidents {
  windowEndKey: string;
  items: MajorIncidentItem[];
  refreshAfterMs: number;
}

let cachedEnvelope: PersistedYtdReport | null = null;
let cachedMajorEnvelope: PersistedMajorIncidents | null = null;
let inFlightReportRefresh: Promise<PersistedYtdReport | null> | null = null;
let inFlightMajorRefresh: Promise<PersistedMajorIncidents | null> | null = null;

export function invalidateYtdRequestsCache(): void {
  cachedEnvelope = null;
  cachedMajorEnvelope = null;
  deletePersistedCache(YTD_REPORT_CACHE_KEY);
  deletePersistedCache(YTD_MAJOR_CACHE_KEY);
}

/** Calcula el próximo corte diario en hora Argentina (UTC-3, default 04:35). */
export function getNextDailyRefreshTimestamp(
  now = new Date(),
  hourArt = 4,
  minuteArt = 35,
): number {
  const artClock = new Date(now.getTime() + ART_OFFSET_MS);
  const year = artClock.getUTCFullYear();
  const month = artClock.getUTCMonth();
  const day = artClock.getUTCDate();
  let target = Date.UTC(year, month, day, hourArt + 3, minuteArt, 0, 0);
  if (target <= now.getTime()) {
    target += 24 * 60 * 60 * 1000;
  }
  return target;
}

/** Extrae el pathname estable de la URL firmada de InvGate (ignora Expires/Signature). */
export function extractExportFingerprint(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.trim();
  }
}

export function getYtdViewId(): number | null {
  const raw = Number.parseInt(getServerEnv("INVGATE_YTD_VIEW_ID"), 10);
  return Number.isInteger(raw) && raw > 0 ? raw : null;
}

export function getYtdExportUrl(): string {
  return getServerEnv("INVGATE_YTD_EXPORT_URL").trim();
}

export function getMajorIncidentsViewId(): number | null {
  const raw = Number.parseInt(
    getServerEnv("INVGATE_MAJOR_INCIDENTS_VIEW_ID"),
    10,
  );
  return Number.isInteger(raw) && raw > 0 ? raw : null;
}

const STATUS_ES_MAP: Record<string, string> = {
  new: "Nuevo",
  open: "Abierto",
  pending: "Pendiente",
  waiting: "En espera",
  "on hold": "En espera",
  solved: "Solucionado",
  resolved: "Solucionado",
  closed: "Cerrado",
  rejected: "Rechazado",
  cancelled: "Cancelado",
  canceled: "Cancelado",
};

function translateStatusEs(rawStatus: string): string {
  const key = rawStatus.trim().toLowerCase();
  return STATUS_ES_MAP[key] ?? rawStatus;
}

/** Parsea filas de /incidents.details.by.view para incidentes masivos dentro de la ventana móvil. */
export function parseMajorIncidents(
  rows: Record<string, unknown>[],
  windowKeys: Set<string>,
): MajorIncidentItem[] {
  const items: MajorIncidentItem[] = [];
  for (const row of rows) {
    const id = Number(row.id ?? row.incident_id ?? 0);
    if (!Number.isFinite(id) || id <= 0) continue;

    const cd = row.creation_date as
      | { formatted?: unknown; value?: unknown }
      | string
      | number
      | undefined;
    const rawDate =
      cd && typeof cd === "object" ? (cd.formatted ?? cd.value) : cd;
    const parsedDate = parseInvgateDate(rawDate);
    if (!parsedDate) continue;

    const year = parsedDate.getFullYear();
    const month = parsedDate.getMonth() + 1;
    const key = formatMonthKey(year, month);
    if (!windowKeys.has(key)) continue;

    const req = row.request as
      | { subject?: string; category?: { label?: string } }
      | undefined;
    const statusObj = row.status as { label?: string } | string | undefined;

    const subject =
      (typeof row.subject === "string" && row.subject.trim()) ||
      (typeof req?.subject === "string" && req.subject.trim()) ||
      `Incidente #${id}`;
    const rawStatus =
      typeof statusObj === "object" && statusObj?.label
        ? statusObj.label
        : typeof statusObj === "string"
          ? statusObj
          : "-";
    const status = translateStatusEs(rawStatus);
    const category = req?.category?.label || "-";

    items.push({
      id,
      subject,
      status,
      category,
      createdAt: parsedDate.toLocaleDateString("es-AR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }),
      key,
      year,
      month,
    });
  }
  return items.sort((a, b) => a.id - b.id);
}

async function fetchMajorIncidentsFromView(
  viewId: number,
  windowEndKey: string,
): Promise<{ ok: true; items: MajorIncidentItem[] } | { ok: false; error: string }> {
  const allRows: Record<string, unknown>[] = [];
  let pageKey: string | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const search = new URLSearchParams({
      view_id: String(viewId),
      sort_by: "id",
      order_by: "asc",
    });
    if (pageKey) search.set("page_key", pageKey);

    const result = await invgateGet<InvgateViewDetailsResponse>(
      `${DETAILS_BY_VIEW_ENDPOINT}?${search.toString()}`,
      20000,
    );
    if (!result.ok) {
      return {
        ok: false,
        error: result.message || "Error consultando vista de incidentes masivos.",
      };
    }

    const pageRows = Array.isArray(result.data?.data) ? result.data.data : [];
    allRows.push(...pageRows);
    const nextKey = result.data?.next_page_key;
    if (!nextKey) break;
    pageKey = nextKey;
  }

  const windowKeys = new Set(
    getRollingMonthWindowsFromEndKey(windowEndKey, ROLLING_WINDOW_MONTHS).map(
      (s) => s.key,
    ),
  );
  return { ok: true, items: parseMajorIncidents(allRows, windowKeys) };
}

function runMajorRefresh(
  viewId: number,
  windowEndKey: string,
  previous: PersistedMajorIncidents | null,
): Promise<PersistedMajorIncidents | null> {
  if (inFlightMajorRefresh) return inFlightMajorRefresh;

  inFlightMajorRefresh = (async () => {
    try {
      const res = await fetchMajorIncidentsFromView(viewId, windowEndKey);
      if (!res.ok) {
        if (previous) {
          const fallback: PersistedMajorIncidents = {
            ...previous,
            refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
          };
          cachedMajorEnvelope = fallback;
          writePersistedCache(YTD_MAJOR_CACHE_KEY, fallback, PERSISTED_TTL_MS);
          return fallback;
        }
        return null;
      }

      const next: PersistedMajorIncidents = {
        windowEndKey,
        items: res.items,
        refreshAfterMs: getNextDailyRefreshTimestamp(new Date()),
      };
      cachedMajorEnvelope = next;
      writePersistedCache(YTD_MAJOR_CACHE_KEY, next, PERSISTED_TTL_MS);
      return next;
    } finally {
      inFlightMajorRefresh = null;
    }
  })();

  return inFlightMajorRefresh;
}

/** Obtiene los incidentes masivos registrados en el mes con mayor volumen de solicitudes. */
export async function getMajorIncidentsForPeakMonth(
  summary: YtdRequestsSummary,
): Promise<MajorIncidentsPeakReport> {
  const viewId = getMajorIncidentsViewId();
  const peak =
    summary.monthlyBreakdown.length > 0
      ? summary.monthlyBreakdown.reduce((best, cur) =>
          cur.count > best.count ? cur : best,
        )
      : null;
  const peakMeta = peak
    ? {
        key: peak.key,
        year: peak.year,
        month: peak.month,
        label: peak.label,
        fullLabel: peak.fullLabel,
        count: peak.count,
      }
    : null;

  if (!viewId) {
    return {
      configured: false,
      viewId: null,
      totalWindow: 0,
      peakMonth: peakMeta,
      peakIncidents: [],
    };
  }

  if (!cachedMajorEnvelope) {
    cachedMajorEnvelope =
      readPersistedCache<PersistedMajorIncidents>(YTD_MAJOR_CACHE_KEY);
  }

  const nowMs = Date.now();
  const validForWindow =
    cachedMajorEnvelope &&
    cachedMajorEnvelope.windowEndKey === summary.windowEndKey
      ? cachedMajorEnvelope
      : null;

  if (validForWindow && nowMs < validForWindow.refreshAfterMs) {
    return {
      configured: true,
      viewId,
      totalWindow: validForWindow.items.length,
      peakMonth: peakMeta,
      peakIncidents: peakMeta
        ? validForWindow.items.filter((i) => i.key === peakMeta.key)
        : [],
    };
  }

  if (validForWindow) {
    void runMajorRefresh(viewId, summary.windowEndKey, validForWindow);
    return {
      configured: true,
      viewId,
      totalWindow: validForWindow.items.length,
      peakMonth: peakMeta,
      peakIncidents: peakMeta
        ? validForWindow.items.filter((i) => i.key === peakMeta.key)
        : [],
    };
  }

  const fresh = await runMajorRefresh(viewId, summary.windowEndKey, null);
  if (!fresh) {
    return {
      configured: true,
      viewId,
      totalWindow: 0,
      peakMonth: peakMeta,
      peakIncidents: [],
      errorMessage: "Error consultando vista de incidentes masivos.",
    };
  }

  return {
    configured: true,
    viewId,
    totalWindow: fresh.items.length,
    peakMonth: peakMeta,
    peakIncidents: peakMeta
      ? fresh.items.filter((i) => i.key === peakMeta.key)
      : [],
  };
}

/**
 * Detecta si existe un mes con volumen significativamente superior al promedio
 * habitual (por defecto >= 10% sobre el promedio de los meses cerrados).
 */
export function detectSignificantPeakMonth(
  monthlyBreakdown: MonthlyBreakdownItem[],
  thresholdRatio = 0.1,
): SignificantPeakMonth | null {
  if (monthlyBreakdown.length < 2) return null;

  const closed = monthlyBreakdown.slice(0, -1);
  const baselinePool = closed.length > 0 ? closed : monthlyBreakdown;
  const baselineAvg =
    baselinePool.reduce((acc, m) => acc + m.count, 0) / baselinePool.length;
  if (baselineAvg <= 0) return null;

  const maxMonth = monthlyBreakdown.reduce((best, cur) =>
    cur.count > best.count ? cur : best,
  );
  const ratio = (maxMonth.count - baselineAvg) / baselineAvg;
  if (ratio < thresholdRatio) return null;

  return {
    key: maxMonth.key,
    year: maxMonth.year,
    month: maxMonth.month,
    label: maxMonth.label,
    fullLabel: maxMonth.fullLabel,
    count: maxMonth.count,
    baselineAvg: Math.round(baselineAvg),
    percentAboveAvg: Number((ratio * 100).toFixed(1)),
  };
}

/** Parsea un CSV exportado desde InvGate Data Exports (soporta ',' o ';'). */
export function parseCsvExport(csvText: string): {
  rows: Record<string, unknown>[];
  metadata: ViewColumnMeta[];
} {
  const firstLine = csvText.split(/\r?\n/, 1)[0] ?? "";
  const delimiter =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)
      ? ";"
      : ",";

  const rows = parseCsv(csvText, {
    columns: true,
    delimiter,
    skip_empty_lines: true,
    bom: true,
    relax_column_count: true,
    trim: true,
  }) as Record<string, unknown>[];

  const firstRow = rows[0];
  const metadata: ViewColumnMeta[] = firstRow
    ? Object.keys(firstRow).map((key) => ({ id: key, label: key }))
    : [];

  return { rows, metadata };
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

const EMPTY_CHANNEL_TREND: ChannelTrend6m = {
  months: [],
  series: [],
  hasFullWindow: false,
};

export function getLastClosedMonthWindows(
  now = new Date(),
  count = 6,
): Array<{ key: string; year: number; month: number; label: string }> {
  const currentYear = now.getFullYear();
  const baseYear = now.getFullYear();
  const baseMonth = now.getMonth(); // 0-indexed
  const slots: Array<{ key: string; year: number; month: number; label: string }> = [];

  for (let offset = count; offset >= 1; offset -= 1) {
    const d = new Date(baseYear, baseMonth - offset, 1);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const key = `${y}-${String(m).padStart(2, "0")}`;
    const shortMonth = MONTH_LABELS[m - 1] ?? `M${m}`;
    const label = y === currentYear ? shortMonth : `${shortMonth} ${String(y).slice(-2)}`;
    slots.push({ key, year: y, month: m, label });
  }
  return slots;
}

export function normalizeMainChannelLabel(rawSource: string): string {
  const trimmed = rawSource.trim();
  if (/^web$/i.test(trimmed)) return "Web";
  if (/^tel[eé]fono$/i.test(trimmed)) return "Teléfono";
  if (/^(correo|mail)$/i.test(trimmed)) return "Correo";
  return "Otros canales";
}

function recordClosedWindowCount(
  map: Record<string, Record<string, number>>,
  monthKey: string,
  channel: string,
): void {
  if (!map[monthKey]) map[monthKey] = {};
  map[monthKey][channel] = (map[monthKey][channel] ?? 0) + 1;
}

export function computeLinearTrend(counts: number[]): {
  slopePerMonth: number | null;
  monthlyRatePercent: number | null;
  deltaPercent: number | null;
  direction: "up" | "down" | "flat";
} {
  const n = counts.length;
  if (n < 2) {
    return {
      slopePerMonth: null,
      monthlyRatePercent: null,
      deltaPercent: null,
      direction: "flat",
    };
  }

  const xBar = (n - 1) / 2;
  const yBar = counts.reduce((acc, v) => acc + v, 0) / n;
  if (yBar <= 0) {
    return {
      slopePerMonth: 0,
      monthlyRatePercent: null,
      deltaPercent: null,
      direction: "flat",
    };
  }

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = i - xBar;
    sxx += dx * dx;
    sxy += dx * (counts[i] - yBar);
  }

  const slope = sxx > 0 ? sxy / sxx : 0;
  const slopePerMonth = Number(slope.toFixed(1));
  const monthlyRatePercent = Number(((slope / yBar) * 100).toFixed(1));
  const deltaPercent = Number((((slope * (n - 1)) / yBar) * 100).toFixed(1));

  let direction: "up" | "down" | "flat" = "flat";
  if (deltaPercent >= 5) direction = "up";
  else if (deltaPercent <= -5) direction = "down";

  return { slopePerMonth, monthlyRatePercent, deltaPercent, direction };
}

export function buildCurrentMonthProjection(
  now: Date,
  currentCount: number,
  monthlyAverage: number,
): CurrentMonthProjection {
  const dayOfMonth = Math.max(1, now.getDate());
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const projectedCount = Math.round((currentCount / dayOfMonth) * daysInMonth);
  const month = now.getMonth() + 1;
  const label = MONTH_LABELS[now.getMonth()] ?? `M${month}`;
  return {
    month,
    label,
    dayOfMonth,
    daysInMonth,
    currentCount,
    projectedCount,
    diffFromAvg: projectedCount - monthlyAverage,
  };
}

export function buildChannelTrend6m(
  windowSlots: Array<{ key: string; year: number; month: number; label: string }>,
  countsByMonthAndSource: Record<string, Record<string, number>>,
): ChannelTrend6m {
  const slotsWithTotals: ChannelTrendMonth[] = windowSlots.map((slot) => {
    const bySource = countsByMonthAndSource[slot.key] ?? {};
    const total = Object.values(bySource).reduce((acc, n) => acc + n, 0);
    return { ...slot, total };
  });

  const firstNonEmptyIdx = slotsWithTotals.findIndex((s) => s.total > 0);
  if (firstNonEmptyIdx === -1) {
    return EMPTY_CHANNEL_TREND;
  }

  const activeMonths = slotsWithTotals.slice(firstNonEmptyIdx);
  const hasFullWindow = activeMonths.length === windowSlots.length;

  const channelTotals = new Map<string, number>();
  for (const m of activeMonths) {
    const bySource = countsByMonthAndSource[m.key] ?? {};
    for (const [src, cnt] of Object.entries(bySource)) {
      channelTotals.set(src, (channelTotals.get(src) ?? 0) + cnt);
    }
  }

  const orderedChannels = Array.from(channelTotals.entries())
    .filter(([src, total]) => src !== "Otros canales" && total > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([src]) => src);

  const series: ChannelTrendSeries[] = orderedChannels.map((source) => {
    const counts = activeMonths.map((m) => countsByMonthAndSource[m.key]?.[source] ?? 0);
    const total = counts.reduce((acc, n) => acc + n, 0);
    const monthlyAverage = Math.round(total / activeMonths.length);
    const last = counts[counts.length - 1] ?? 0;
    const prev = counts.length >= 2 ? (counts[counts.length - 2] ?? 0) : 0;

    const { slopePerMonth, monthlyRatePercent, deltaPercent, direction } =
      computeLinearTrend(counts);
    const vsPrevMonthPercent =
      counts.length >= 2 && prev > 0
        ? Number((((last - prev) / prev) * 100).toFixed(1))
        : null;

    return {
      source,
      counts,
      total,
      monthlyAverage,
      slopePerMonth,
      monthlyRatePercent,
      deltaPercent,
      vsPrevMonthPercent,
      direction,
    };
  });

  return {
    months: activeMonths,
    series,
    hasFullWindow,
  };
}

function buildRollingWindowSummary(params: {
  now: Date;
  windowSlots: MonthWindowSlot[];
  countsByMonthMap: Map<string, number>;
  countsBySource: Map<string, number>;
  closedCountsBySource: Map<string, number>;
  closedWindowSlots: Array<{ key: string; year: number; month: number; label: string }>;
  closedWindowCounts: Record<string, Record<string, number>>;
  hasSourceCol: boolean;
}): {
  summary: YtdRequestsSummary;
  hasFullClosedWindow: boolean;
} {
  const {
    now,
    windowSlots,
    countsByMonthMap,
    countsBySource,
    closedCountsBySource,
    closedWindowSlots,
    closedWindowCounts,
    hasSourceCol,
  } = params;

  const year = now.getFullYear();
  const windowEndKey = windowSlots[windowSlots.length - 1]?.key ?? getMonthKey(now);
  const slotsWithCounts = windowSlots.map((slot) => ({
    ...slot,
    count: countsByMonthMap.get(slot.key) ?? 0,
  }));
  const hasFullClosedWindow = windowSlots
    .slice(0, -1)
    .every((s) => (countsByMonthMap.get(s.key) ?? 0) > 0);

  const channelTrend6m = hasSourceCol
    ? buildChannelTrend6m(closedWindowSlots, closedWindowCounts)
    : EMPTY_CHANNEL_TREND;

  const firstNonEmptyIdx = slotsWithCounts.findIndex((s) => s.count > 0);
  if (firstNonEmptyIdx === -1) {
    return {
      summary: {
        year,
        windowStartKey: windowSlots[0]?.key ?? windowEndKey,
        windowEndKey,
        windowLabel: "",
        hasFullWindow: false,
        monthsElapsed: 0,
        closedMonthsCount: 0,
        closedTotalYtd: 0,
        totalYtd: 0,
        monthlyAverage: 0,
        currentMonthProjection: null,
        hasDateBreakdown: true,
        monthlyBreakdown: [],
        hasSourceBreakdown: hasSourceCol,
        sourceBreakdown: [],
        channelTrend6m,
      },
      hasFullClosedWindow: false,
    };
  }

  const activeMonths = slotsWithCounts.slice(firstNonEmptyIdx);
  const hasFullWindow = firstNonEmptyIdx === 0;
  const closedActive = activeMonths.slice(0, -1);
  const closedMonthsCount = closedActive.length;
  const closedTotalYtd = closedActive.reduce((acc, m) => acc + m.count, 0);
  const totalYtd = activeMonths.reduce((acc, m) => acc + m.count, 0);
  const monthsElapsed = activeMonths.length;
  const avgDivisor = closedMonthsCount > 0 ? closedMonthsCount : Math.max(1, monthsElapsed);
  const monthlyAverage =
    closedMonthsCount > 0
      ? Math.round(closedTotalYtd / closedMonthsCount)
      : Math.round(totalYtd / Math.max(1, monthsElapsed));

  let runningTotal = 0;
  const monthlyBreakdown: MonthlyBreakdownItem[] = activeMonths.map((slot, idx) => {
    runningTotal += slot.count;
    const isPartial = slot.key === windowEndKey;
    const sharePercent =
      totalYtd > 0 ? Number(((slot.count / totalYtd) * 100).toFixed(1)) : 0;
    const cumulativeAvg = Math.round(runningTotal / (idx + 1));
    const diffFromAvg = isPartial ? null : Math.round(slot.count - monthlyAverage);
    return {
      key: slot.key,
      year: slot.year,
      month: slot.month,
      label: slot.label,
      fullLabel: slot.fullLabel,
      count: slot.count,
      sharePercent,
      cumulativeAvg,
      diffFromAvg,
      isPartial,
    };
  });

  const currentMonthProjection = buildCurrentMonthProjection(
    now,
    countsByMonthMap.get(windowEndKey) ?? 0,
    monthlyAverage,
  );

  return {
    summary: {
      year,
      windowStartKey: activeMonths[0].key,
      windowEndKey,
      windowLabel: formatWindowLabel(activeMonths[0], activeMonths[activeMonths.length - 1]),
      hasFullWindow,
      monthsElapsed,
      closedMonthsCount,
      closedTotalYtd,
      totalYtd,
      monthlyAverage,
      currentMonthProjection,
      hasDateBreakdown: true,
      monthlyBreakdown,
      hasSourceBreakdown: hasSourceCol,
      sourceBreakdown: hasSourceCol
        ? buildSourceBreakdown(
            countsBySource,
            totalYtd,
            avgDivisor,
            closedMonthsCount > 0 ? closedCountsBySource : undefined,
          )
        : [],
      channelTrend6m,
    },
    hasFullClosedWindow,
  };
}

/**
 * Parser lineal de CSV sin alocar ~115k objetos en memoria.
 * Si `closedSnapshot` corresponde a la misma ventana (`windowEndKey`) y tiene
 * todos los meses cerrados completos, saltea sus filas y solo acumula el mes en curso.
 */
export function computeYtdSummaryFromCsv(
  csvText: string,
  now = new Date(),
  closedSnapshot?: ClosedMonthsSnapshot | null,
): {
  summary: YtdRequestsSummary;
  closedSnapshot: ClosedMonthsSnapshot | null;
} {
  const cleanText = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const firstNl = cleanText.indexOf("\n");
  const headerLine = (firstNl === -1 ? cleanText : cleanText.slice(0, firstNl)).replace(/\r$/, "");
  if (!headerLine.trim()) {
    return { summary: computeYtdSummary([], [], now), closedSnapshot: null };
  }

  const delimiter =
    (headerLine.match(/;/g)?.length ?? 0) > (headerLine.match(/,/g)?.length ?? 0)
      ? ";"
      : ",";
  const headers = splitCsvLine(headerLine, delimiter);
  const metadata: ViewColumnMeta[] = headers.map((h) => ({ id: h, label: h }));

  const dateColId = findCreationDateColumnId(metadata);
  const sourceColId = findSourceColumnId(metadata);
  const dateColIdx = dateColId ? headers.indexOf(dateColId) : -1;
  const sourceColIdx = sourceColId ? headers.indexOf(sourceColId) : -1;

  const windowSlots = getRollingMonthWindows(now, ROLLING_WINDOW_MONTHS);
  const windowKeys = new Set(windowSlots.map((s) => s.key));
  const closedSlotKeys = new Set(windowSlots.slice(0, -1).map((s) => s.key));
  const windowEndKey = windowSlots[windowSlots.length - 1]?.key ?? getMonthKey(now);

  const canReuseClosed = Boolean(
    closedSnapshot &&
      dateColIdx >= 0 &&
      closedSnapshot.windowEndKey === windowEndKey &&
      closedSnapshot.hasFullClosedWindow &&
      closedSnapshot.windowCountsByMonth &&
      closedSnapshot.closedWindowCountsByMonthAndSource,
  );

  const closedWindowSlots = getLastClosedMonthWindows(now, 6);
  const closedWindowKeys = new Set(closedWindowSlots.map((s) => s.key));
  const closedWindowCounts: Record<string, Record<string, number>> = {};

  const countsByMonthMap = new Map<string, number>();
  const countsBySource = new Map<string, number>();
  const closedCountsBySource = new Map<string, number>();
  let totalNoDate = 0;

  if (canReuseClosed && closedSnapshot) {
    for (const [mKey, c] of Object.entries(closedSnapshot.windowCountsByMonth)) {
      countsByMonthMap.set(mKey, c);
    }
    for (const [src, cnt] of Object.entries(closedSnapshot.countsBySource)) {
      countsBySource.set(src, cnt);
      closedCountsBySource.set(src, cnt);
    }
    for (const [mKey, bySrc] of Object.entries(
      closedSnapshot.closedWindowCountsByMonthAndSource,
    )) {
      closedWindowCounts[mKey] = { ...bySrc };
    }
  }

  let pos = firstNl === -1 ? cleanText.length : firstNl + 1;
  while (pos < cleanText.length) {
    const nextNl = cleanText.indexOf("\n", pos);
    const rawLine = nextNl === -1 ? cleanText.slice(pos) : cleanText.slice(pos, nextNl);
    pos = nextNl === -1 ? cleanText.length : nextNl + 1;

    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) continue;

    const fields = splitCsvLine(line, delimiter);

    if (dateColIdx >= 0) {
      const parsed = parseInvgateDate(fields[dateColIdx]);
      if (!parsed) continue;

      const mKey = formatMonthKey(parsed.getFullYear(), parsed.getMonth() + 1);
      if (sourceColIdx >= 0 && !canReuseClosed && closedWindowKeys.has(mKey)) {
        const rawSrc = fields[sourceColIdx] ?? "";
        recordClosedWindowCount(
          closedWindowCounts,
          mKey,
          normalizeMainChannelLabel(rawSrc),
        );
      }

      if (!windowKeys.has(mKey)) continue;
      if (canReuseClosed && closedSlotKeys.has(mKey)) continue;

      countsByMonthMap.set(mKey, (countsByMonthMap.get(mKey) ?? 0) + 1);

      if (sourceColIdx >= 0) {
        const rawSrc = fields[sourceColIdx];
        const label = rawSrc && rawSrc.trim() ? rawSrc.trim() : "Sin especificar";
        countsBySource.set(label, (countsBySource.get(label) ?? 0) + 1);
        if (!canReuseClosed && closedSlotKeys.has(mKey)) {
          closedCountsBySource.set(
            label,
            (closedCountsBySource.get(label) ?? 0) + 1,
          );
        }
      }
    } else {
      totalNoDate += 1;
      if (sourceColIdx >= 0) {
        const rawSrc = fields[sourceColIdx];
        const label = rawSrc && rawSrc.trim() ? rawSrc.trim() : "Sin especificar";
        countsBySource.set(label, (countsBySource.get(label) ?? 0) + 1);
      }
    }
  }

  if (dateColIdx < 0) {
    return {
      summary: {
        year: now.getFullYear(),
        windowStartKey: windowSlots[0]?.key ?? windowEndKey,
        windowEndKey,
        windowLabel: "",
        hasFullWindow: false,
        monthsElapsed: ROLLING_WINDOW_MONTHS,
        closedMonthsCount: 0,
        closedTotalYtd: 0,
        totalYtd: totalNoDate,
        monthlyAverage: Math.round(totalNoDate / ROLLING_WINDOW_MONTHS),
        currentMonthProjection: null,
        hasDateBreakdown: false,
        monthlyBreakdown: [],
        hasSourceBreakdown: sourceColIdx >= 0,
        sourceBreakdown:
          sourceColIdx >= 0
            ? buildSourceBreakdown(countsBySource, totalNoDate, ROLLING_WINDOW_MONTHS)
            : [],
        channelTrend6m: EMPTY_CHANNEL_TREND,
      },
      closedSnapshot: null,
    };
  }

  const { summary, hasFullClosedWindow } = buildRollingWindowSummary({
    now,
    windowSlots,
    countsByMonthMap,
    countsBySource,
    closedCountsBySource,
    closedWindowSlots,
    closedWindowCounts,
    hasSourceCol: sourceColIdx >= 0,
  });

  const nextClosedSnapshot: ClosedMonthsSnapshot =
    canReuseClosed && closedSnapshot
      ? closedSnapshot
      : {
          windowEndKey,
          hasFullClosedWindow,
          windowCountsByMonth: Object.fromEntries(
            windowSlots
              .slice(0, -1)
              .map((s) => [s.key, countsByMonthMap.get(s.key) ?? 0]),
          ),
          countsBySource: Object.fromEntries(closedCountsBySource.entries()),
          closedWindowCountsByMonthAndSource: closedWindowCounts,
        };

  return {
    summary,
    closedSnapshot: nextClosedSnapshot,
  };
}

/** Parsea fechas de InvGate en formato ISO, DD/MM/YYYY o timestamp Unix. */
export function parseInvgateDate(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === "") return null;

  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Unix timestamp en string numérico
  if (/^\d{10,13}$/.test(trimmed)) {
    return parseInvgateDate(Number(trimmed));
  }

  // Formato DD/MM/YYYY[,][ HH:mm[:ss]]
  const dmyMatch = trimmed.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:(?:,\s*|[ T])(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    const hour = Number(dmyMatch[4] ?? 0);
    const min = Number(dmyMatch[5] ?? 0);
    const sec = Number(dmyMatch[6] ?? 0);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(year, month - 1, day, hour, min, sec);
    if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
      return null;
    }
    return d;
  }

  // ISO / YYYY-MM-DD HH:mm:ss
  const normalized = trimmed.includes(" ") && !trimmed.includes("T")
    ? trimmed.replace(" ", "T")
    : trimmed;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Detecta el ID de columna correspondiente a la fecha de creación en metadata. */
export function findCreationDateColumnId(
  metadata: ViewColumnMeta[] = [],
): string | null {
  const knownIds = new Set([
    "created_at",
    "creation_date",
    "date_created",
    "created",
    "fecha_creacion",
  ]);
  for (const col of metadata) {
    if (knownIds.has(col.id.toLowerCase())) return col.id;
  }
  for (const col of metadata) {
    if (/creaci[oó]n|creation\s*date|created\s*at/i.test(col.label)) {
      return col.id;
    }
  }
  return null;
}

/** Detecta el ID de columna correspondiente al origen/canal en metadata. */
export function findSourceColumnId(
  metadata: ViewColumnMeta[] = [],
): string | null {
  const knownIds = new Set([
    "source",
    "source_id",
    "origin",
    "channel",
    "origen",
    "fuente",
  ]);
  for (const col of metadata) {
    if (knownIds.has(col.id.toLowerCase())) return col.id;
  }
  for (const col of metadata) {
    if (/origen|fuente|canal|source/i.test(col.label)) {
      return col.id;
    }
  }
  return null;
}

function buildSourceBreakdown(
  countsBySource: Map<string, number>,
  totalYtd: number,
  avgDivisor: number,
  closedCountsBySource?: Map<string, number>,
): SourceBreakdownItem[] {
  const safeDivisor = Math.max(1, avgDivisor);
  return Array.from(countsBySource.entries())
    .map(([source, count]) => {
      const closedCount = closedCountsBySource
        ? (closedCountsBySource.get(source) ?? 0)
        : undefined;
      const avgBase = closedCount !== undefined ? closedCount : count;
      return {
        source,
        count,
        closedCount,
        monthlyAverage: Math.round(avgBase / safeDivisor),
        sharePercent:
          totalYtd > 0 ? Number(((count / totalYtd) * 100).toFixed(1)) : 0,
      };
    })
    .sort((a, b) => b.count - a.count);
}

/** Agrupa los canales secundarios en "Otros canales" manteniendo el 100% del total. */
export function filterMainSources(
  items: SourceBreakdownItem[],
  avgDivisor = 1,
): SourceBreakdownItem[] {
  const main: SourceBreakdownItem[] = [];
  let othersCount = 0;
  let othersClosedCount = 0;
  let hasClosed = false;

  for (const item of items) {
    if (/^(web|tel[eé]fono|correo|mail)$/i.test(item.source.trim())) {
      main.push(item);
    } else {
      othersCount += item.count;
      if (item.closedCount !== undefined) {
        hasClosed = true;
        othersClosedCount += item.closedCount;
      }
    }
  }

  const total = main.reduce((acc, item) => acc + item.count, 0) + othersCount;
  const result = main.map((item) => ({
    ...item,
    sharePercent:
      total > 0 ? Number(((item.count / total) * 100).toFixed(1)) : 0,
  }));

  if (othersCount > 0) {
    const avgBase = hasClosed ? othersClosedCount : othersCount;
    result.push({
      source: "Otros canales",
      count: othersCount,
      closedCount: hasClosed ? othersClosedCount : undefined,
      monthlyAverage: Math.round(avgBase / Math.max(1, avgDivisor)),
      sharePercent:
        total > 0 ? Number(((othersCount / total) * 100).toFixed(1)) : 0,
    });
  }

  return result;
}

/** Calcula totales y promedio mensual de la ventana móvil de 12 meses (incluyendo el mes actual). */
export function computeYtdSummary(
  rows: Record<string, unknown>[],
  metadata: ViewColumnMeta[],
  now = new Date(),
): YtdRequestsSummary {
  const windowSlots = getRollingMonthWindows(now, ROLLING_WINDOW_MONTHS);
  const windowKeys = new Set(windowSlots.map((s) => s.key));
  const closedSlotKeys = new Set(windowSlots.slice(0, -1).map((s) => s.key));
  const windowEndKey = windowSlots[windowSlots.length - 1]?.key ?? getMonthKey(now);
  const dateColId = findCreationDateColumnId(metadata);
  const sourceColId = findSourceColumnId(metadata);
  const countsBySource = new Map<string, number>();

  const recordSource = (row: Record<string, unknown>) => {
    if (!sourceColId) return;
    const rawVal = row[sourceColId];
    const label =
      typeof rawVal === "string" && rawVal.trim()
        ? rawVal.trim()
        : "Sin especificar";
    countsBySource.set(label, (countsBySource.get(label) ?? 0) + 1);
  };

  if (!dateColId) {
    const totalYtd = rows.length;
    for (const row of rows) {
      recordSource(row);
    }
    return {
      year: now.getFullYear(),
      windowStartKey: windowSlots[0]?.key ?? windowEndKey,
      windowEndKey,
      windowLabel: "",
      hasFullWindow: false,
      monthsElapsed: rows.length > 0 ? ROLLING_WINDOW_MONTHS : 0,
      closedMonthsCount: 0,
      closedTotalYtd: 0,
      totalYtd,
      monthlyAverage: rows.length > 0 ? Math.round(totalYtd / ROLLING_WINDOW_MONTHS) : 0,
      currentMonthProjection: null,
      hasDateBreakdown: false,
      monthlyBreakdown: [],
      hasSourceBreakdown: Boolean(sourceColId),
      sourceBreakdown: sourceColId
        ? buildSourceBreakdown(countsBySource, totalYtd, ROLLING_WINDOW_MONTHS)
        : [],
      channelTrend6m: EMPTY_CHANNEL_TREND,
    };
  }

  const closedWindowSlots = getLastClosedMonthWindows(now, 6);
  const closedWindowKeys = new Set(closedWindowSlots.map((s) => s.key));
  const closedWindowCounts: Record<string, Record<string, number>> = {};

  const closedCountsBySource = new Map<string, number>();
  const countsByMonthMap = new Map<string, number>();

  for (const row of rows) {
    const parsed = parseInvgateDate(row[dateColId]);
    if (!parsed) continue;

    const mKey = formatMonthKey(parsed.getFullYear(), parsed.getMonth() + 1);
    if (sourceColId && closedWindowKeys.has(mKey)) {
      const rawVal = row[sourceColId];
      const rawSrc = typeof rawVal === "string" ? rawVal : "";
      recordClosedWindowCount(
        closedWindowCounts,
        mKey,
        normalizeMainChannelLabel(rawSrc),
      );
    }

    if (!windowKeys.has(mKey)) continue;
    countsByMonthMap.set(mKey, (countsByMonthMap.get(mKey) ?? 0) + 1);
    recordSource(row);
    if (sourceColId && closedSlotKeys.has(mKey)) {
      const rawVal = row[sourceColId];
      const label =
        typeof rawVal === "string" && rawVal.trim()
          ? rawVal.trim()
          : "Sin especificar";
      closedCountsBySource.set(label, (closedCountsBySource.get(label) ?? 0) + 1);
    }
  }

  return buildRollingWindowSummary({
    now,
    windowSlots,
    countsByMonthMap,
    countsBySource,
    closedCountsBySource,
    closedWindowSlots,
    closedWindowCounts,
    hasSourceCol: Boolean(sourceColId),
  }).summary;
}

async function fetchExportEnvelope(
  exportUrl: string,
  previousEnvelope: PersistedYtdReport | null,
  forceFullRebuild: boolean,
): Promise<PersistedYtdReport> {
  const emptySummary = computeYtdSummary([], [], new Date());
  const apiKey = getServerEnv("INVGATE_API_KEY") || getServerEnv("INVGATE_QA_API_KEY");
  const apiUsername =
    getServerEnv("INVGATE_API_USERNAME") ||
    getServerEnv("INVGATE_QA_API_USERNAME") ||
    "portalmda";

  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.Authorization = `Basic ${btoa(`${apiUsername}:${apiKey}`)}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);

  try {
    let response = await fetch(exportUrl, { headers, signal: controller.signal });
    if (!response.ok) {
      return {
        report: {
          configured: true,
          viewId: null,
          sourceType: "export",
          dataSource: "error",
          errorMessage: `[InvGate Export] HTTP ${response.status}: ${response.statusText}`,
          fetchedAt: new Date().toISOString(),
          summary: emptySummary,
        },
        exportFingerprint: null,
        closedSnapshot: null,
        refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
      };
    }

    const contentType = response.headers.get("content-type") ?? "";
    let csvText = await response.text();
    let fingerprint: string | null = null;

    // Si InvGate devuelve JSON con URL de descarga, verificar fingerprint antes de bajar los 3,1 MB
    if (contentType.includes("application/json") || csvText.trimStart().startsWith("{")) {
      try {
        const json = JSON.parse(csvText) as {
          status?: string;
          info?: string;
          url?: string;
          download_url?: string;
        };
        const followUrl = json.url || json.download_url;
        if (followUrl) {
          fingerprint = extractExportFingerprint(followUrl);
          if (
            !forceFullRebuild &&
            previousEnvelope &&
            previousEnvelope.exportFingerprint === fingerprint &&
            previousEnvelope.report.dataSource === "invgate"
          ) {
            return {
              ...previousEnvelope,
              refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
            };
          }

          response = await fetch(followUrl, { signal: controller.signal });
          if (!response.ok) {
            return {
              report: {
                configured: true,
                viewId: null,
                sourceType: "export",
                dataSource: "error",
                errorMessage: `[InvGate Export] HTTP ${response.status}: ${response.statusText}`,
                fetchedAt: new Date().toISOString(),
                summary: emptySummary,
              },
              exportFingerprint: null,
              closedSnapshot: null,
              refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
            };
          }
          csvText = await response.text();
        } else if (json.status === "ERROR") {
          return {
            report: {
              configured: true,
              viewId: null,
              sourceType: "export",
              dataSource: "error",
              errorMessage: json.info || "Error al consultar la exportación de InvGate.",
              fetchedAt: new Date().toISOString(),
              summary: emptySummary,
            },
            exportFingerprint: null,
            closedSnapshot: null,
            refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
          };
        }
      } catch {
        // No era JSON válido; continuar como CSV
      }
    }

    const now = new Date();
    const shouldReuseSnapshot =
      !forceFullRebuild &&
      previousEnvelope?.report?.summary?.windowEndKey === getMonthKey(now) &&
      previousEnvelope?.closedSnapshot?.hasFullClosedWindow;
    const { summary, closedSnapshot } = computeYtdSummaryFromCsv(
      csvText,
      now,
      shouldReuseSnapshot ? previousEnvelope?.closedSnapshot : null,
    );

    return {
      schemaVersion: YTD_SCHEMA_VERSION,
      report: {
        configured: true,
        viewId: null,
        sourceType: "export",
        dataSource: "invgate",
        fetchedAt: now.toISOString(),
        summary,
      },
      exportFingerprint: fingerprint,
      closedSnapshot,
      refreshAfterMs: getNextDailyRefreshTimestamp(now),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error desconocido";
    return {
      report: {
        configured: true,
        viewId: null,
        sourceType: "export",
        dataSource: "error",
        errorMessage: `[InvGate Export] Error de red: ${message}`,
        fetchedAt: new Date().toISOString(),
        summary: emptySummary,
      },
      exportFingerprint: null,
      closedSnapshot: null,
      refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchViewEnvelope(viewId: number): Promise<PersistedYtdReport> {
  const emptySummary = computeYtdSummary([], [], new Date());
  const allRows: Record<string, unknown>[] = [];
  let metadata: ViewColumnMeta[] = [];
  let pageKey: string | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const search = new URLSearchParams({
      view_id: String(viewId),
      sort_by: "id",
      order_by: "asc",
    });
    if (pageKey) search.set("page_key", pageKey);

    const result = await invgateGet<InvgateViewDetailsResponse>(
      `${DETAILS_BY_VIEW_ENDPOINT}?${search.toString()}`,
      25000,
    );

    if (!result.ok) {
      return {
        report: {
          configured: true,
          viewId,
          sourceType: "view",
          dataSource: "error",
          errorMessage: result.message || "Error consultando la vista de InvGate.",
          fetchedAt: new Date().toISOString(),
          summary: emptySummary,
        },
        exportFingerprint: null,
        closedSnapshot: null,
        refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
      };
    }

    if (page === 0 && Array.isArray(result.data?.metadata)) {
      metadata = result.data.metadata;
    }

    const pageRows = Array.isArray(result.data?.data) ? result.data.data : [];
    allRows.push(...pageRows);

    const nextKey = result.data?.next_page_key;
    if (!nextKey) break;
    pageKey = nextKey;
  }

  const now = new Date();
  return {
    schemaVersion: YTD_SCHEMA_VERSION,
    report: {
      configured: true,
      viewId,
      sourceType: "view",
      dataSource: "invgate",
      fetchedAt: now.toISOString(),
      summary: computeYtdSummary(allRows, metadata, now),
    },
    exportFingerprint: null,
    closedSnapshot: null,
    refreshAfterMs: getNextDailyRefreshTimestamp(now),
  };
}

function runReportRefresh(
  previousEnvelope: PersistedYtdReport | null,
  forceFullRebuild: boolean,
): Promise<PersistedYtdReport | null> {
  if (inFlightReportRefresh) return inFlightReportRefresh;

  inFlightReportRefresh = (async () => {
    try {
      const exportUrl = getYtdExportUrl();
      let next: PersistedYtdReport | null = null;

      if (exportUrl) {
        next = await fetchExportEnvelope(
          exportUrl,
          previousEnvelope,
          forceFullRebuild,
        );
      } else {
        const viewId = getYtdViewId();
        if (viewId) {
          next = await fetchViewEnvelope(viewId);
        }
      }

      if (!next) return null;

      if (next.report.dataSource === "invgate") {
        cachedEnvelope = next;
        writePersistedCache(YTD_REPORT_CACHE_KEY, next, PERSISTED_TTL_MS);
        return next;
      }

      if (previousEnvelope && previousEnvelope.report.dataSource === "invgate") {
        const fallback: PersistedYtdReport = {
          ...previousEnvelope,
          refreshAfterMs: Date.now() + RETRY_BACKOFF_MS,
        };
        cachedEnvelope = fallback;
        writePersistedCache(YTD_REPORT_CACHE_KEY, fallback, PERSISTED_TTL_MS);
        return next; // retorna el error al caller si fue forzado; SWR ya devolvió previous
      }

      return next;
    } finally {
      inFlightReportRefresh = null;
    }
  })();

  return inFlightReportRefresh;
}

/** Fuerza reconstrucción completa del CSV y de los incidentes masivos sin borrar cache buena si falla. */
export async function forceRefreshYtdRequests(): Promise<{
  ok: boolean;
  error?: string;
  report?: YtdRequestsReport;
}> {
  if (!cachedEnvelope) {
    cachedEnvelope = readPersistedCache<PersistedYtdReport>(YTD_REPORT_CACHE_KEY);
  }
  const previousValid = isValidPersistedReport(
    cachedEnvelope,
    getMonthKey(new Date()),
  )
    ? cachedEnvelope
    : null;
  const res = await runReportRefresh(previousValid, true);
  if (!res) {
    return { ok: false, error: "No hay fuente de InvGate configurada." };
  }
  if (res.report.dataSource !== "invgate") {
    return {
      ok: false,
      error: res.report.errorMessage || "Error actualizando datos desde InvGate.",
    };
  }

  const majorViewId = getMajorIncidentsViewId();
  if (majorViewId) {
    await runMajorRefresh(
      majorViewId,
      res.report.summary.windowEndKey,
      cachedMajorEnvelope,
    );
  }

  return { ok: true, report: res.report };
}

/** Obtiene el reporte de últimos 12 meses desde cache persistida (04:35 ART diario + SWR) o InvGate. */
export async function getYtdRequestsReport(): Promise<YtdRequestsReport> {
  if (!cachedEnvelope) {
    cachedEnvelope = readPersistedCache<PersistedYtdReport>(YTD_REPORT_CACHE_KEY);
  }

  const currentWindowEndKey = getMonthKey(new Date());
  const validEnvelope = isValidPersistedReport(cachedEnvelope, currentWindowEndKey)
    ? cachedEnvelope
    : null;

  if (validEnvelope && Date.now() < validEnvelope.refreshAfterMs) {
    return validEnvelope.report;
  }

  if (validEnvelope) {
    void runReportRefresh(validEnvelope, false);
    return validEnvelope.report;
  }

  const exportUrl = getYtdExportUrl();
  const viewId = getYtdViewId();
  if (!exportUrl && !viewId) {
    return {
      configured: false,
      viewId: null,
      sourceType: "none",
      dataSource: "unconfigured",
      fetchedAt: new Date().toISOString(),
      summary: computeYtdSummary([], [], new Date()),
    };
  }

  const fresh = await runReportRefresh(null, !validEnvelope);
  if (!fresh) {
    return {
      configured: true,
      viewId: viewId ?? null,
      sourceType: exportUrl ? "export" : viewId ? "view" : "none",
      dataSource: "error",
      errorMessage: "No se pudo obtener el reporte de InvGate.",
      fetchedAt: new Date().toISOString(),
      summary: computeYtdSummary([], [], new Date()),
    };
  }

  return fresh.report;
}
