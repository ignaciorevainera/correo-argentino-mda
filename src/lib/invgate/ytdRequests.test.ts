import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseInvgateDate,
  findCreationDateColumnId,
  findSourceColumnId,
  parseCsvExport,
  filterMainSources,
  parseMajorIncidents,
  detectSignificantPeakMonth,
  getNextDailyRefreshTimestamp,
  extractExportFingerprint,
  computeYtdSummaryFromCsv,
  computeYtdSummary,
  computeLinearTrend,
  isValidPersistedReport,
  YTD_SCHEMA_VERSION,
} from "./ytdRequests";

describe("parseInvgateDate", () => {
  it("parses ISO datetime strings", () => {
    const d = parseInvgateDate("2026-04-15 14:30:00");
    assert.ok(d);
    assert.equal(d.getFullYear(), 2026);
    assert.equal(d.getMonth(), 3); // Abril = 3 (0-indexed)
    assert.equal(d.getDate(), 15);
  });

  it("parses ISO T-separated strings", () => {
    const d = parseInvgateDate("2026-01-05T09:15:00Z");
    assert.ok(d);
    assert.equal(d.getUTCFullYear(), 2026);
    assert.equal(d.getUTCMonth(), 0);
  });

  it("parses DD/MM/YYYY and DD/MM/YYYY HH:mm formats", () => {
    const d1 = parseInvgateDate("25/03/2026");
    assert.ok(d1);
    assert.equal(d1.getFullYear(), 2026);
    assert.equal(d1.getMonth(), 2);
    assert.equal(d1.getDate(), 25);

    const d2 = parseInvgateDate("09/11/2026 08:45");
    assert.ok(d2);
    assert.equal(d2.getFullYear(), 2026);
    assert.equal(d2.getMonth(), 10);
    assert.equal(d2.getDate(), 9);

    const d3 = parseInvgateDate("01/01/2026, 00:23");
    assert.ok(d3);
    assert.equal(d3.getFullYear(), 2026);
    assert.equal(d3.getMonth(), 0);
    assert.equal(d3.getDate(), 1);
  });

  it("parses Unix timestamps in seconds and milliseconds", () => {
    const sec = parseInvgateDate(1772323200); // 2026-03-01T00:00:00Z
    assert.ok(sec);
    assert.equal(sec.getUTCFullYear(), 2026);

    const ms = parseInvgateDate(1772323200000);
    assert.ok(ms);
    assert.equal(ms.getUTCFullYear(), 2026);
  });

  it("returns null for empty, null, or invalid values", () => {
    assert.equal(parseInvgateDate(null), null);
    assert.equal(parseInvgateDate(undefined), null);
    assert.equal(parseInvgateDate(""), null);
    assert.equal(parseInvgateDate("not-a-date"), null);
    assert.equal(parseInvgateDate("32/13/2026"), null);
  });
});

describe("findCreationDateColumnId", () => {
  it("detects standard InvGate creation date column IDs and labels", () => {
    assert.equal(
      findCreationDateColumnId([
        { id: "incident_id", label: "ID" },
        { id: "created_at", label: "Fecha de creación" },
      ]),
      "created_at",
    );

    assert.equal(
      findCreationDateColumnId([
        { id: "col_1", label: "Creation Date" },
      ]),
      "col_1",
    );
  });

  it("returns null when no creation date column is present", () => {
    assert.equal(
      findCreationDateColumnId([
        { id: "incident_id", label: "ID" },
        { id: "status", label: "Estado" },
      ]),
      null,
    );
  });
});

describe("computeYtdSummary", () => {
  it("computes monthly totals and YTD average accurately", () => {
    const now = new Date(2026, 2, 20); // Marzo 2026 (3 meses transcurridos)
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2026-01-10 10:00:00" },
      { incident_id: 2, created_at: "2026-01-20 11:00:00" },
      { incident_id: 3, created_at: "2026-02-05 09:00:00" },
      { incident_id: 4, created_at: "2026-03-01 08:00:00" },
      { incident_id: 5, created_at: "2026-03-15 12:00:00" },
      { incident_id: 6, created_at: "2026-03-18 16:00:00" },
      // Fila de otro año debe excluirse cuando hay columna de fecha
      { incident_id: 99, created_at: "2025-12-31 23:59:00" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.year, 2026);
    assert.equal(summary.monthsElapsed, 3);
    assert.equal(summary.closedMonthsCount, 2);
    assert.equal(summary.closedTotalYtd, 3);
    assert.equal(summary.totalYtd, 6);
    assert.equal(summary.monthlyAverage, 2); // Math.round(3 / 2) sobre meses cerrados
    assert.equal(summary.hasDateBreakdown, true);
    assert.equal(summary.monthlyBreakdown.length, 3);
    assert.deepEqual(
      summary.monthlyBreakdown.map((m) => m.count),
      [2, 1, 3],
    );
    assert.equal(summary.monthlyBreakdown[2].isPartial, true);
    assert.equal(summary.monthlyBreakdown[2].diffFromAvg, null);
    assert.ok(summary.currentMonthProjection);
    assert.equal(summary.currentMonthProjection.dayOfMonth, 20);
    assert.equal(summary.currentMonthProjection.daysInMonth, 31);
    assert.equal(summary.currentMonthProjection.projectedCount, Math.round((3 / 20) * 31));
  });

  it("handles missing creation date column gracefully by computing overall YTD average", () => {
    const now = new Date(2026, 3, 10); // Abril 2026 (4 meses)
    const metadata = [{ id: "incident_id", label: "ID" }];
    const rows = [
      { incident_id: 1 },
      { incident_id: 2 },
      { incident_id: 3 },
      { incident_id: 4 },
      { incident_id: 5 },
      { incident_id: 6 },
      { incident_id: 7 },
      { incident_id: 8 },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.totalYtd, 8);
    assert.equal(summary.monthsElapsed, 4);
    assert.equal(summary.monthlyAverage, 2);
    assert.equal(summary.hasDateBreakdown, false);
    assert.equal(summary.monthlyBreakdown.length, 0);
  });

  it("handles empty dataset without division by zero", () => {
    const now = new Date(2026, 0, 5); // Enero 2026 (1 mes)
    const summary = computeYtdSummary([], [], now);
    assert.equal(summary.totalYtd, 0);
    assert.equal(summary.monthsElapsed, 1);
    assert.equal(summary.monthlyAverage, 0);
    assert.equal(summary.hasSourceBreakdown, false);
    assert.deepEqual(summary.sourceBreakdown, []);
  });

  it("computes breakdown by request source (Web, Teléfono, Mail)", () => {
    const now = new Date(2026, 1, 15); // Febrero 2026 (2 meses)
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2026-01-10 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2026-01-12 10:00:00", source: "Web" },
      { incident_id: 3, created_at: "2026-02-01 10:00:00", source: "Teléfono" },
      { incident_id: 4, created_at: "2026-02-05 10:00:00", source: "Mail" },
      { incident_id: 5, created_at: "2025-12-20 10:00:00", source: "Web" }, // año anterior, excluido
    ];

    assert.equal(findSourceColumnId(metadata), "source");
    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.hasSourceBreakdown, true);
    assert.equal(summary.closedMonthsCount, 1);
    assert.equal(summary.totalYtd, 4);
    assert.equal(summary.sourceBreakdown.length, 3);
    assert.equal(summary.sourceBreakdown[0].source, "Web");
    assert.equal(summary.sourceBreakdown[0].count, 2);
    assert.equal(summary.sourceBreakdown[0].monthlyAverage, 2); // 2 en 1 mes cerrado
    assert.equal(summary.sourceBreakdown[0].sharePercent, 50);
  });
});

describe("parseCsvExport", () => {
  it("parses InvGate CSV export with BOM and computes summary", () => {
    const csv =
      "\uFEFFID,Fecha de creación,Origen\n" +
      "101,2026-01-15 09:00:00,Web\n" +
      "102,2026-02-10 14:30:00,Teléfono\n" +
      "103,2026-02-20 11:00:00,Mail\n";

    const { rows, metadata } = parseCsvExport(csv);
    assert.equal(rows.length, 3);
    assert.equal(metadata.length, 3);

    const summary = computeYtdSummary(rows, metadata, new Date(2026, 1, 25));
    assert.equal(summary.totalYtd, 3);
    assert.equal(summary.closedMonthsCount, 1);
    assert.equal(summary.monthlyAverage, 1); // Math.round(1 / 1) sobre meses cerrados
    assert.equal(summary.hasDateBreakdown, true);
    assert.equal(summary.hasSourceBreakdown, true);
    assert.equal(summary.sourceBreakdown.length, 3);
  });

  it("groups secondary sources into 'Otros canales' and computes sharePercent over total", () => {
    const filtered = filterMainSources([
      { source: "Web", count: 60, monthlyAverage: 5, sharePercent: 50 },
      { source: "Teléfono", count: 30, monthlyAverage: 3, sharePercent: 25 },
      { source: "Correo", count: 10, monthlyAverage: 1, sharePercent: 8.3 },
      { source: "API", count: 20, monthlyAverage: 2, sharePercent: 16.7 },
    ], 12);
    assert.equal(filtered.length, 4);
    assert.equal(filtered[0].sharePercent, 50);
    assert.equal(filtered[1].sharePercent, 25);
    assert.equal(filtered[2].sharePercent, 8.3);
    assert.equal(filtered[3].source, "Otros canales");
    assert.equal(filtered[3].count, 20);
    assert.equal(filtered[3].sharePercent, 16.7);
  });

  it("handles semicolon-delimited CSV exports", () => {
    const csv =
      "ID;Fecha de creación;Origen\n" +
      "1;15/01/2026 09:00;Web\n" +
      "2;10/02/2026 14:30;Web\n";

    const { rows, metadata } = parseCsvExport(csv);
    assert.equal(rows.length, 2);
    const summary = computeYtdSummary(rows, metadata, new Date(2026, 1, 25));
    assert.equal(summary.totalYtd, 2);
    assert.equal(summary.sourceBreakdown[0].source, "Web");
  });

  it("parses major incidents from view 96 format and filters by peak month", () => {
    const rawRows = [
      {
        id: 101,
        subject: "Caída Red Sucursales",
        status: { id: 6, label: "Closed" },
        request: { category: { label: "TI > Redes" } },
        creation_date: { value: 1788264000, formatted: "2026-09-01T12:00:00+00:00" },
      },
      {
        id: 102,
        subject: "Falla Correo",
        status: { id: 2, label: "Open" },
        request: { category: { label: "TI > Correo" } },
        creation_date: { value: 1767367393, formatted: "2026-01-02T15:23:13+00:00" },
      },
    ];
    const all = parseMajorIncidents(rawRows, 2026);
    assert.equal(all.length, 2);
    const sep = all.filter((i) => i.month === 9);
    assert.equal(sep.length, 1);
    assert.equal(sep[0].id, 101);
    assert.equal(sep[0].subject, "Caída Red Sucursales");
    assert.equal(sep[0].status, "Cerrado");
  });

  it("detects significant peak month when >= 10% above closed baseline", () => {
    const months = [
      { month: 1, label: "Ene", count: 8000, sharePercent: 20, cumulativeAvg: 8000, diffFromAvg: 0 },
      { month: 2, label: "Feb", count: 8000, sharePercent: 20, cumulativeAvg: 8000, diffFromAvg: 0 },
      { month: 3, label: "Mar", count: 10500, sharePercent: 40, cumulativeAvg: 8833, diffFromAvg: 1667 },
      { month: 4, label: "Abr", count: 100, sharePercent: 1, cumulativeAvg: 6650, diffFromAvg: -6550 },
    ];
    const peak = detectSignificantPeakMonth(months);
    assert.ok(peak);
    assert.equal(peak.month, 3);
    assert.equal(peak.label, "Mar");
    assert.equal(peak.count, 10500);
    assert.ok(peak.percentAboveAvg >= 10);
  });

  it("returns null when no month exceeds the threshold", () => {
    const months = [
      { month: 1, label: "Ene", count: 8000, sharePercent: 33, cumulativeAvg: 8000, diffFromAvg: 0 },
      { month: 2, label: "Feb", count: 8200, sharePercent: 34, cumulativeAvg: 8100, diffFromAvg: 0 },
      { month: 3, label: "Mar", count: 7900, sharePercent: 33, cumulativeAvg: 8033, diffFromAvg: 0 },
    ];
    assert.equal(detectSignificantPeakMonth(months), null);
  });
});

describe("getNextDailyRefreshTimestamp", () => {
  it("returns today 04:35 ART when called before 04:35 ART", () => {
    const before = new Date("2026-12-01T04:00:00-03:00");
    const expected = new Date("2026-12-01T04:35:00-03:00").getTime();
    assert.equal(getNextDailyRefreshTimestamp(before), expected);
  });

  it("returns tomorrow 04:35 ART when called at or after 04:35 ART", () => {
    const atCutoff = new Date("2026-12-01T04:35:00-03:00");
    const after = new Date("2026-12-01T15:00:00-03:00");
    const expected = new Date("2026-12-02T04:35:00-03:00").getTime();
    assert.equal(getNextDailyRefreshTimestamp(atCutoff), expected);
    assert.equal(getNextDailyRefreshTimestamp(after), expected);
  });
});

describe("extractExportFingerprint", () => {
  it("ignores signed query params and compares pathname only", () => {
    const u1 =
      "https://us-east-1.servicedesk.invgateusercontent.net/correoargentino/uploads/data_exports/2026/12/abc/Solicitudes_2026-12-01.csv?Expires=111&Signature=AAA";
    const u2 =
      "https://us-east-1.servicedesk.invgateusercontent.net/correoargentino/uploads/data_exports/2026/12/abc/Solicitudes_2026-12-01.csv?Expires=222&Signature=BBB";
    const u3 =
      "https://us-east-1.servicedesk.invgateusercontent.net/correoargentino/uploads/data_exports/2026/12/abc/Solicitudes_2026-12-02.csv?Expires=222&Signature=BBB";

    assert.equal(extractExportFingerprint(u1), extractExportFingerprint(u2));
    assert.notEqual(extractExportFingerprint(u1), extractExportFingerprint(u3));
  });

  it("falls back cleanly for non-URL strings", () => {
    assert.equal(extractExportFingerprint("  local-file.csv "), "local-file.csv");
  });
});

describe("computeYtdSummaryFromCsv", () => {
  it("matches full scan when reusing closedSnapshot incrementally", () => {
    const csv =
      '\uFEFFID,Origen,"Fecha de creación"\n' +
      '1,Web,"01/01/2026, 00:23"\n' +
      '2,Teléfono,"15/01/2026, 10:00"\n' +
      '3,Web,"10/02/2026, 12:00"\n' +
      '4,Correo,"05/03/2026, 09:30"\n' +
      '5,Web,"12/03/2026, 14:15"\n';

    const mar = new Date(2026, 2, 20); // Marzo (2 meses cerrados: Ene, Feb)
    const full = computeYtdSummaryFromCsv(csv, mar, null);
    assert.equal(full.summary.totalYtd, 5);
    assert.ok(full.closedSnapshot);
    assert.equal(full.closedSnapshot.closedThroughMonth, 2);
    assert.deepEqual(full.closedSnapshot.countsByMonth, [2, 1]);

    const incremental = computeYtdSummaryFromCsv(csv, mar, full.closedSnapshot);
    assert.deepEqual(incremental.summary, full.summary);
  });

  it("rebuilds automatically when month advances and closedSnapshot is stale", () => {
    const csv =
      "ID;Origen;Fecha de creación\n" +
      "1;Web;01/01/2026 09:00\n" +
      "2;Web;10/02/2026 10:00\n" +
      "3;Teléfono;05/03/2026 11:00\n" +
      "4;Correo;02/04/2026 12:00\n";

    const mar = new Date(2026, 2, 20);
    const { closedSnapshot } = computeYtdSummaryFromCsv(csv, mar, null);
    assert.equal(closedSnapshot?.closedThroughMonth, 2);

    const apr = new Date(2026, 3, 10); // Abril -> espera closedThroughMonth === 3
    const rebuilt = computeYtdSummaryFromCsv(csv, apr, closedSnapshot);
    assert.equal(rebuilt.summary.totalYtd, 4);
    assert.equal(rebuilt.closedSnapshot?.closedThroughMonth, 3);
    assert.deepEqual(rebuilt.closedSnapshot?.countsByMonth, [1, 1, 1]);
  });
});

describe("channelTrend6m", () => {
  it("computes last 6 closed months within the same year excluding current month", () => {
    const now = new Date(2026, 11, 10); // 10 Dic 2026 -> Jun..Nov
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2026-06-10 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2026-07-10 10:00:00", source: "Web" },
      { incident_id: 3, created_at: "2026-08-10 10:00:00", source: "Web" },
      { incident_id: 4, created_at: "2026-09-10 10:00:00", source: "Web" },
      { incident_id: 5, created_at: "2026-10-10 10:00:00", source: "Web" },
      { incident_id: 6, created_at: "2026-11-10 10:00:00", source: "Web" },
      { incident_id: 7, created_at: "2026-11-12 10:00:00", source: "Teléfono" },
      // Diciembre (mes en curso) debe excluirse de channelTrend6m
      { incident_id: 8, created_at: "2026-12-05 10:00:00", source: "Web" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.channelTrend6m.hasFullWindow, true);
    assert.deepEqual(
      summary.channelTrend6m.months.map((m) => m.label),
      ["Jun", "Jul", "Ago", "Sep", "Oct", "Nov"],
    );
    const web = summary.channelTrend6m.series.find((s) => s.source === "Web");
    assert.ok(web);
    assert.deepEqual(web.counts, [1, 1, 1, 1, 1, 1]);
  });

  it("handles year boundary rolling 6 closed months without polluting totalYtd", () => {
    const now = new Date(2027, 1, 15); // 15 Feb 2027 -> Ago 26..Ene 27
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2026-08-05 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2026-09-05 10:00:00", source: "Web" },
      { incident_id: 3, created_at: "2026-10-05 10:00:00", source: "Web" },
      { incident_id: 4, created_at: "2026-11-05 10:00:00", source: "Web" },
      { incident_id: 5, created_at: "2026-12-05 10:00:00", source: "Web" },
      { incident_id: 6, created_at: "2027-01-05 10:00:00", source: "Web" },
      { incident_id: 7, created_at: "2027-02-05 10:00:00", source: "Web" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.totalYtd, 2); // Solo 2027
    assert.equal(summary.channelTrend6m.hasFullWindow, true);
    assert.deepEqual(
      summary.channelTrend6m.months.map((m) => m.label),
      ["Ago 26", "Sep 26", "Oct 26", "Nov 26", "Dic 26", "Ene"],
    );
  });

  it("trims leading empty months when export has fewer than 6 closed months", () => {
    const now = new Date(2026, 2, 10); // 10 Mar 2026 -> solo Ene y Feb tienen datos
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2026-01-10 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2026-02-10 10:00:00", source: "Web" },
      { incident_id: 3, created_at: "2026-03-05 10:00:00", source: "Web" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.channelTrend6m.hasFullWindow, false);
    assert.deepEqual(
      summary.channelTrend6m.months.map((m) => m.label),
      ["Ene", "Feb"],
    );
  });

  it("groups channels, normalizes Mail to Correo, and computes deltaPercent and direction", () => {
    const now = new Date(2026, 3, 10); // Abr 2026 -> Ene, Feb, Mar cerrados
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      // Web: 10 -> 10 -> 12 (+20%, up)
      ...Array.from({ length: 10 }, (_, i) => ({
        incident_id: i + 1,
        created_at: "2026-01-10 10:00:00",
        source: "Web",
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        incident_id: 100 + i,
        created_at: "2026-02-10 10:00:00",
        source: "Web",
      })),
      ...Array.from({ length: 12 }, (_, i) => ({
        incident_id: 200 + i,
        created_at: "2026-03-10 10:00:00",
        source: "Web",
      })),
      // Mail / Correo: 10 -> 10 -> 8 (-20%, down)
      ...Array.from({ length: 10 }, (_, i) => ({
        incident_id: 300 + i,
        created_at: "2026-01-10 10:00:00",
        source: "Mail",
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        incident_id: 400 + i,
        created_at: "2026-02-10 10:00:00",
        source: "Correo",
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        incident_id: 500 + i,
        created_at: "2026-03-10 10:00:00",
        source: "Mail",
      })),
      // Otros canales (API + Chat)
      { incident_id: 601, created_at: "2026-01-10 10:00:00", source: "API" },
      { incident_id: 602, created_at: "2026-03-10 10:00:00", source: "Chat" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    const { series } = summary.channelTrend6m;
    assert.equal(series.some((s) => s.source === "Otros canales"), false);

    const web = series.find((s) => s.source === "Web");
    assert.ok(web);
    assert.equal(web.total, 32);
    assert.equal(web.monthlyAverage, 11);
    assert.equal(web.deltaPercent, 18.8);
    assert.equal(web.vsPrevMonthPercent, 20);
    assert.equal(web.direction, "up");

    const correo = series.find((s) => s.source === "Correo");
    assert.ok(correo);
    assert.equal(correo.total, 28);
    assert.equal(correo.deltaPercent, -21.4);
    assert.equal(correo.direction, "down");
  });

  it("returns deltaPercent null for single month and handles leading zero with OLS without NaN", () => {
    const single = computeLinearTrend([42]);
    assert.equal(single.deltaPercent, null);
    assert.equal(single.slopePerMonth, null);
    assert.equal(single.direction, "flat");

    const fromZero = computeLinearTrend([0, 10, 20, 30]);
    assert.equal(fromZero.slopePerMonth, 10);
    assert.equal(fromZero.deltaPercent, 200);
    assert.equal(fromZero.direction, "up");

    const now = new Date(2026, 2, 10); // Ene, Feb
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2026-01-10 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2026-02-10 10:00:00", source: "Web" },
      { incident_id: 3, created_at: "2026-02-11 10:00:00", source: "Teléfono" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    const tel = summary.channelTrend6m.series.find((s) => s.source === "Teléfono");
    assert.ok(tel);
    assert.deepEqual(tel.counts, [0, 1]);
    assert.equal(tel.slopePerMonth, 1);
    assert.equal(tel.deltaPercent, 200);
    assert.equal(tel.direction, "up");
  });

  it("computes OLS trend accurately on real-like 6-month series", () => {
    const res = computeLinearTrend([8595, 9650, 9762, 10066, 9588, 9432]);
    assert.equal(res.slopePerMonth, 122.9);
    assert.equal(res.monthlyRatePercent, 1.3);
    assert.equal(res.deltaPercent, 6.5);
    assert.equal(res.direction, "up");
  });

  it("validates persisted cache schemaVersion and channelTrend6m presence", () => {
    const valid = {
      schemaVersion: YTD_SCHEMA_VERSION,
      report: {
        configured: true,
        viewId: null,
        sourceType: "export" as const,
        dataSource: "invgate" as const,
        fetchedAt: new Date().toISOString(),
        summary: computeYtdSummary([], [], new Date(2026, 5, 10)),
      },
      exportFingerprint: null,
      closedSnapshot: null,
      refreshAfterMs: Date.now() + 10000,
    };
    assert.equal(isValidPersistedReport(valid, 2026), true);
    assert.equal(isValidPersistedReport({ ...valid, schemaVersion: 2 }, 2026), false);
    assert.equal(
      isValidPersistedReport(
        {
          ...valid,
          report: {
            ...valid.report,
            summary: { ...valid.report.summary, channelTrend6m: undefined as never },
          },
        },
        2026,
      ),
      false,
    );
  });

  it("reuses ClosedMonthsSnapshot in computeYtdSummaryFromCsv preserving channelTrend6m", () => {
    const csv =
      "ID,Origen,Fecha de creación\n" +
      '1,Web,"05/01/2026, 09:00"\n' +
      '2,Teléfono,"15/01/2026, 10:00"\n' +
      '3,Web,"10/02/2026, 12:00"\n' +
      '4,Mail,"05/03/2026, 09:30"\n';

    const mar = new Date(2026, 2, 20);
    const full = computeYtdSummaryFromCsv(csv, mar, null);
    assert.ok(full.closedSnapshot);
    assert.ok(full.closedSnapshot.closedWindowCountsByMonthAndSource);

    const incremental = computeYtdSummaryFromCsv(csv, mar, full.closedSnapshot);
    assert.deepEqual(incremental.summary.channelTrend6m, full.summary.channelTrend6m);
  });
});
