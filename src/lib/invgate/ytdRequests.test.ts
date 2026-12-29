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
  getRollingMonthWindows,
  getMonthKey,
  fetchAllViewPages,
  createReportRefreshCoordinator,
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
      findCreationDateColumnId([{ id: "col_1", label: "Creation Date" }]),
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

describe("getRollingMonthWindows", () => {
  it("returns 12 months ending in current month across year boundary", () => {
    const slots = getRollingMonthWindows(new Date("2027-01-15T12:00:00-03:00"), 12); // 15 Ene 2027 ART
    assert.equal(slots.length, 12);
    assert.equal(slots[0].key, "2026-02");
    assert.equal(slots[0].label, "Feb 26");
    assert.equal(slots[0].fullLabel, "Feb 2026");
    assert.equal(slots[10].key, "2026-12");
    assert.equal(slots[10].label, "Dic 26");
    assert.equal(slots[11].key, "2027-01");
    assert.equal(slots[11].label, "Ene");
    assert.equal(slots[11].fullLabel, "Ene 2027");
  });

  it("uses ART (UTC-3) at month/year boundary regardless of server TZ", () => {
    // 2027-01-01T01:00:00Z es 2026-12-31 22:00 ART
    const boundary = new Date("2027-01-01T01:00:00Z");
    assert.equal(getMonthKey(boundary), "2026-12");
    const slots = getRollingMonthWindows(boundary, 12);
    assert.equal(slots[0].key, "2026-01");
    assert.equal(slots[11].key, "2026-12");

    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      // Explícito Z: 01:00 UTC del 1/1 = 22:00 ART del 31/12 -> incluido en 2026-12
      { incident_id: 1, created_at: "2027-01-01T01:00:00Z", source: "Web" },
      // Local ART sin offset: 23:00 del 31/12 -> incluido en 2026-12
      { incident_id: 2, created_at: "2026-12-31 23:00:00", source: "Web" },
      // Explícito Z: 03:10 UTC del 1/1 = 00:10 ART del 1/1 -> fuera de 2026-12
      { incident_id: 3, created_at: "2027-01-01T03:10:00Z", source: "Web" },
    ];
    const summary = computeYtdSummary(rows, metadata, boundary);
    assert.equal(summary.windowEndKey, "2026-12");
    assert.equal(summary.windowLabel, "Dic 2026");
    assert.equal(summary.totalYtd, 2);
    assert.equal(summary.currentMonthProjection?.dayOfMonth, 31);
  });

  it("returns Ene..Dic without year suffix when in December", () => {
    const slots = getRollingMonthWindows(new Date(2026, 11, 28), 12); // 28 Dic 2026
    assert.equal(slots.length, 12);
    assert.equal(slots[0].key, "2026-01");
    assert.equal(slots[0].label, "Ene");
    assert.equal(slots[11].key, "2026-12");
    assert.equal(slots[11].label, "Dic");
  });
});

describe("computeYtdSummary (rolling 12 months including current)", () => {
  it("computes full 12-month window across year boundary (Feb 2026 -> Ene 2027) and excludes out-of-window rows", () => {
    const now = new Date("2027-01-15T12:00:00-03:00"); // 15 Ene 2027 ART
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      // Fuera de ventana (13 meses atrás) -> excluido
      { incident_id: 999, created_at: "2026-01-10 10:00:00", source: "Web" },
      // Futuro -> excluido
      { incident_id: 1000, created_at: "2027-02-01 10:00:00", source: "Web" },
      // 11 meses cerrados: Feb 2026 .. Dic 2026 (2 tickets en Feb, 1 en cada otro mes = 12)
      { incident_id: 1, created_at: "2026-02-05 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2026-02-15 10:00:00", source: "Teléfono" },
      { incident_id: 3, created_at: "2026-03-10 10:00:00", source: "Web" },
      { incident_id: 4, created_at: "2026-04-10 10:00:00", source: "Web" },
      { incident_id: 5, created_at: "2026-05-10 10:00:00", source: "Web" },
      { incident_id: 6, created_at: "2026-06-10 10:00:00", source: "Web" },
      { incident_id: 7, created_at: "2026-07-10 10:00:00", source: "Web" },
      { incident_id: 8, created_at: "2026-08-10 10:00:00", source: "Web" },
      { incident_id: 9, created_at: "2026-09-10 10:00:00", source: "Web" },
      { incident_id: 10, created_at: "2026-10-10 10:00:00", source: "Web" },
      { incident_id: 11, created_at: "2026-11-10 10:00:00", source: "Web" },
      { incident_id: 12, created_at: "2026-12-10 10:00:00", source: "Correo" },
      // Mes en curso: Ene 2027 (3 tickets)
      { incident_id: 13, created_at: "2027-01-02 10:00:00", source: "Web" },
      { incident_id: 14, created_at: "2027-01-05 10:00:00", source: "Web" },
      { incident_id: 15, created_at: "2027-01-12 10:00:00", source: "Teléfono" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.year, 2027);
    assert.equal(summary.windowStartKey, "2026-02");
    assert.equal(summary.windowEndKey, "2027-01");
    assert.equal(summary.windowLabel, "Feb 2026 – Ene 2027");
    assert.equal(summary.hasFullWindow, true);
    assert.equal(summary.monthsElapsed, 12);
    assert.equal(summary.closedMonthsCount, 11);
    assert.equal(summary.closedTotalYtd, 12);
    assert.equal(summary.totalYtd, 15);
    assert.equal(summary.monthlyAverage, 1); // Math.round(12 / 11)
    assert.equal(summary.hasDateBreakdown, true);
    assert.equal(summary.monthlyBreakdown.length, 12);
    assert.equal(summary.monthlyBreakdown[0].key, "2026-02");
    assert.equal(summary.monthlyBreakdown[0].fullLabel, "Feb 2026");
    assert.equal(summary.monthlyBreakdown[0].count, 2);
    assert.equal(summary.monthlyBreakdown[0].isPartial, false);
    assert.equal(summary.monthlyBreakdown[11].key, "2027-01");
    assert.equal(summary.monthlyBreakdown[11].fullLabel, "Ene 2027");
    assert.equal(summary.monthlyBreakdown[11].count, 3);
    assert.equal(summary.monthlyBreakdown[11].isPartial, true);
    assert.equal(summary.monthlyBreakdown[11].diffFromAvg, null);
    assert.ok(summary.currentMonthProjection);
    assert.equal(summary.currentMonthProjection.dayOfMonth, 15);
    assert.equal(summary.currentMonthProjection.daysInMonth, 31);
    assert.equal(summary.currentMonthProjection.projectedCount, Math.round((3 / 15) * 31));
  });

  it("keeps closedTotalYtd and source monthlyAverage at 1 when 11 closed months have 1 each and current month has 11", () => {
    const now = new Date(2027, 0, 15); // 15 Ene 2027
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const closedRows = Array.from({ length: 11 }, (_, idx) => {
      const d = new Date(2026, 1 + idx, 10, 10, 0, 0);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      return {
        incident_id: idx + 1,
        created_at: `${y}-${m}-10 10:00:00`,
        source: "Web",
      };
    });
    const currentRows = Array.from({ length: 11 }, (_, idx) => ({
      incident_id: 100 + idx,
      created_at: `2027-01-${String(idx + 1).padStart(2, "0")} 10:00:00`,
      source: "Web",
    }));

    const summary = computeYtdSummary([...closedRows, ...currentRows], metadata, now);
    assert.equal(summary.closedMonthsCount, 11);
    assert.equal(summary.closedTotalYtd, 11);
    assert.equal(summary.totalYtd, 22);
    assert.equal(summary.monthlyAverage, 1);

    const sources = filterMainSources(summary.sourceBreakdown, summary.closedMonthsCount);
    assert.equal(sources.length, 1);
    assert.equal(sources[0].count, 22);
    assert.equal(sources[0].closedCount, 11);
    assert.equal(sources[0].monthlyAverage, 1);
  });

  it("trims leading empty months before history begins so averages are not diluted", () => {
    const now = new Date(2026, 2, 20); // Marzo 2026 -> ventana 2025-04..2026-03
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
    ];
    const rows = [
      // InvGate arranca en Nov 2025
      { incident_id: 1, created_at: "2025-11-21 10:00:00" },
      { incident_id: 2, created_at: "2025-12-10 10:00:00" },
      { incident_id: 3, created_at: "2025-12-20 10:00:00" },
      { incident_id: 4, created_at: "2026-01-10 10:00:00" },
      { incident_id: 5, created_at: "2026-01-20 11:00:00" },
      { incident_id: 6, created_at: "2026-02-05 09:00:00" },
      { incident_id: 7, created_at: "2026-03-01 08:00:00" },
      { incident_id: 8, created_at: "2026-03-15 12:00:00" },
      { incident_id: 9, created_at: "2026-03-18 16:00:00" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.hasFullWindow, false);
    assert.equal(summary.windowStartKey, "2025-11");
    assert.equal(summary.windowEndKey, "2026-03");
    assert.equal(summary.windowLabel, "Nov 2025 – Mar 2026");
    assert.equal(summary.monthsElapsed, 5);
    assert.equal(summary.closedMonthsCount, 4); // Nov, Dic, Ene, Feb
    assert.equal(summary.closedTotalYtd, 6);
    assert.equal(summary.totalYtd, 9);
    assert.equal(summary.monthlyAverage, 2); // Math.round(6 / 4)
    assert.deepEqual(
      summary.monthlyBreakdown.map((m) => m.key),
      ["2025-11", "2025-12", "2026-01", "2026-02", "2026-03"],
    );
  });

  it("handles January with only current-month rows gracefully", () => {
    const now = new Date(2027, 0, 10); // Ene 2027 sin datos de 2026
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2027-01-02 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2027-01-05 10:00:00", source: "Web" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.hasFullWindow, false);
    assert.equal(summary.monthsElapsed, 1);
    assert.equal(summary.closedMonthsCount, 0);
    assert.equal(summary.closedTotalYtd, 0);
    assert.equal(summary.totalYtd, 2);
    assert.equal(summary.monthlyAverage, 2);
    assert.equal(summary.windowLabel, "Ene 2027");
  });

  it("does not report hasFullWindow when intermediate closed months are missing", () => {
    const now = new Date("2027-01-15T12:00:00-03:00"); // Feb 2026..Ene 2027
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2026-02-10 10:00:00" },
      { incident_id: 2, created_at: "2026-04-10 10:00:00" },
      { incident_id: 3, created_at: "2027-01-10 10:00:00" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.hasFullWindow, false);
    assert.equal(summary.hasDataBeforeWindow, false);
    assert.equal(summary.missingClosedMonths.length, 9);
    assert.ok(summary.missingClosedMonths.includes("Mar 2026"));
    assert.ok(summary.missingClosedMonths.includes("Dic 2026"));
  });

  it("preserves an empty leading month when the dataset contains rows strictly before the window", () => {
    const now = new Date("2026-12-28T12:00:00-03:00"); // Ene 2026..Dic 2026
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2025-12-15 10:00:00" }, // anterior a Ene 2026
      // Ene 2026 vacío genuinamente
      ...Array.from({ length: 11 }, (_, idx) => ({
        incident_id: 10 + idx,
        created_at: `2026-${String(idx + 2).padStart(2, "0")}-10 10:00:00`,
      })),
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.hasDataBeforeWindow, true);
    assert.equal(summary.windowStartKey, "2026-01");
    assert.equal(summary.hasFullWindow, false);
    assert.deepEqual(summary.missingClosedMonths, ["Ene 2026"]);
    assert.equal(summary.monthsElapsed, 12);
    assert.equal(summary.closedMonthsCount, 11);
  });

  it("returns zeros without division by zero when dataset is completely outside the 12-month window", () => {
    const now = new Date(2026, 11, 28); // Dic 2026 -> ventana 2026-01..2026-12
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
    ];
    const rows = [
      { incident_id: 1, created_at: "2025-11-21 08:56:00" },
      { incident_id: 2, created_at: "2025-12-31 15:50:00" },
    ];

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.totalYtd, 0);
    assert.equal(summary.closedTotalYtd, 0);
    assert.equal(summary.closedMonthsCount, 0);
    assert.equal(summary.monthsElapsed, 0);
    assert.equal(summary.monthlyAverage, 0);
    assert.equal(summary.hasFullWindow, false);
    assert.deepEqual(summary.monthlyBreakdown, []);
    assert.equal(summary.currentMonthProjection, null);
  });

  it("returns insufficient-data state when creation date column is missing (no unfiltered 12m totals)", () => {
    const now = new Date(2026, 3, 10); // Abril 2026
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "source", label: "Origen" },
    ];
    const rows = Array.from({ length: 24 }, (_, i) => ({
      incident_id: i + 1,
      source: "Web",
    }));

    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.totalYtd, 0);
    assert.equal(summary.monthsElapsed, 0);
    assert.equal(summary.closedMonthsCount, 0);
    assert.equal(summary.closedTotalYtd, 0);
    assert.equal(summary.monthlyAverage, 0);
    assert.equal(summary.hasFullWindow, false);
    assert.equal(summary.hasDateBreakdown, false);
    assert.equal(summary.monthlyBreakdown.length, 0);
    assert.equal(summary.sourceBreakdown.length, 0);
    assert.equal(summary.currentMonthProjection, null);
  });

  it("handles empty dataset without division by zero", () => {
    const now = new Date(2026, 0, 5); // Enero 2026
    const summary = computeYtdSummary([], [], now);
    assert.equal(summary.totalYtd, 0);
    assert.equal(summary.monthsElapsed, 0);
    assert.equal(summary.monthlyAverage, 0);
    assert.equal(summary.hasSourceBreakdown, false);
    assert.deepEqual(summary.sourceBreakdown, []);
  });

  it("computes breakdown by request source including previous year inside rolling window", () => {
    const now = new Date(2026, 1, 15); // Febrero 2026 -> ventana 2025-03..2026-02
    const metadata = [
      { id: "incident_id", label: "ID" },
      { id: "created_at", label: "Fecha de creación" },
      { id: "source", label: "Origen" },
    ];
    const rows = [
      { incident_id: 5, created_at: "2025-12-20 10:00:00", source: "Web" }, // incluido (dentro de 12m)
      { incident_id: 1, created_at: "2026-01-10 10:00:00", source: "Web" },
      { incident_id: 2, created_at: "2026-01-12 10:00:00", source: "Web" },
      { incident_id: 3, created_at: "2026-02-01 10:00:00", source: "Teléfono" },
      { incident_id: 4, created_at: "2026-02-05 10:00:00", source: "Mail" },
      { incident_id: 99, created_at: "2025-02-28 23:59:00", source: "Web" }, // fuera de ventana
    ];

    assert.equal(findSourceColumnId(metadata), "source");
    const summary = computeYtdSummary(rows, metadata, now);
    assert.equal(summary.hasSourceBreakdown, true);
    assert.equal(summary.hasDataBeforeWindow, true); // 2025-02-28 es anterior a 2025-03
    assert.equal(summary.hasFullWindow, false);
    assert.equal(summary.closedMonthsCount, 11); // no recorta meses 0 si hay filas previas a la ventana
    assert.equal(summary.missingClosedMonths.length, 9);
    assert.equal(summary.totalYtd, 5);
    assert.equal(summary.sourceBreakdown[0].source, "Web");
    assert.equal(summary.sourceBreakdown[0].count, 3);
    assert.equal(summary.sourceBreakdown[0].closedCount, 3);
    assert.equal(summary.sourceBreakdown[0].monthlyAverage, 0); // Math.round(3 / 11)
    assert.equal(summary.sourceBreakdown[0].sharePercent, 60);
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
    assert.equal(summary.monthlyAverage, 1);
    assert.equal(summary.hasDateBreakdown, true);
    assert.equal(summary.hasSourceBreakdown, true);
    assert.equal(summary.sourceBreakdown.length, 3);
  });

  it("groups secondary sources into 'Otros canales' and computes sharePercent over total", () => {
    const filtered = filterMainSources(
      [
        { source: "Web", count: 60, monthlyAverage: 5, sharePercent: 50 },
        { source: "Teléfono", count: 30, monthlyAverage: 3, sharePercent: 25 },
        { source: "Correo", count: 10, monthlyAverage: 1, sharePercent: 8.3 },
        { source: "API", count: 20, monthlyAverage: 2, sharePercent: 16.7 },
      ],
      12,
    );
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

  it("parses major incidents across two years and distinguishes same month number by YYYY-MM key", () => {
    const rawRows = [
      {
        id: 100,
        subject: "Caída Vieja (Ene 2026)",
        status: { id: 6, label: "Closed" },
        request: { category: { label: "TI > Redes" } },
        creation_date: { value: 1767367393, formatted: "2026-01-02T15:23:13+00:00" },
      },
      {
        id: 101,
        subject: "Caída Red Sucursales",
        status: { id: 6, label: "Closed" },
        request: { category: { label: "TI > Redes" } },
        creation_date: { value: 1788264000, formatted: "2026-09-01T12:00:00+00:00" },
      },
      {
        id: 102,
        subject: "Falla Correo Ene 2027",
        status: { id: 2, label: "Open" },
        request: { category: { label: "TI > Correo" } },
        creation_date: { value: 1798896000, formatted: "2027-01-02T12:00:00+00:00" },
      },
    ];
    const windowKeys = new Set([
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
      "2027-01",
    ]);
    const all = parseMajorIncidents(rawRows, windowKeys);
    assert.equal(all.length, 2); // Excluye 2026-01
    const jan27 = all.filter((i) => i.key === "2027-01");
    assert.equal(jan27.length, 1);
    assert.equal(jan27[0].id, 102);
    const sep = all.filter((i) => i.key === "2026-09");
    assert.equal(sep.length, 1);
    assert.equal(sep[0].id, 101);
    assert.equal(sep[0].subject, "Caída Red Sucursales");
    assert.equal(sep[0].status, "Cerrado");
  });

  it("detects significant peak month preserving key, year and fullLabel", () => {
    const months = [
      { key: "2026-01", year: 2026, month: 1, label: "Ene", fullLabel: "Ene 2026", count: 8000, sharePercent: 20, cumulativeAvg: 8000, diffFromAvg: 0, isPartial: false },
      { key: "2026-02", year: 2026, month: 2, label: "Feb", fullLabel: "Feb 2026", count: 8000, sharePercent: 20, cumulativeAvg: 8000, diffFromAvg: 0, isPartial: false },
      { key: "2026-03", year: 2026, month: 3, label: "Mar", fullLabel: "Mar 2026", count: 10500, sharePercent: 40, cumulativeAvg: 8833, diffFromAvg: 1667, isPartial: false },
      { key: "2026-04", year: 2026, month: 4, label: "Abr", fullLabel: "Abr 2026", count: 100, sharePercent: 1, cumulativeAvg: 6650, diffFromAvg: null, isPartial: true },
    ];
    const peak = detectSignificantPeakMonth(months);
    assert.ok(peak);
    assert.equal(peak.key, "2026-03");
    assert.equal(peak.year, 2026);
    assert.equal(peak.month, 3);
    assert.equal(peak.label, "Mar");
    assert.equal(peak.fullLabel, "Mar 2026");
    assert.equal(peak.count, 10500);
    assert.ok(peak.percentAboveAvg >= 10);
  });

  it("returns null when no month exceeds the threshold", () => {
    const months = [
      { key: "2026-01", year: 2026, month: 1, label: "Ene", fullLabel: "Ene 2026", count: 8000, sharePercent: 33, cumulativeAvg: 8000, diffFromAvg: 0, isPartial: false },
      { key: "2026-02", year: 2026, month: 2, label: "Feb", fullLabel: "Feb 2026", count: 8200, sharePercent: 34, cumulativeAvg: 8100, diffFromAvg: 0, isPartial: false },
      { key: "2026-03", year: 2026, month: 3, label: "Mar", fullLabel: "Mar 2026", count: 7900, sharePercent: 33, cumulativeAvg: 8033, diffFromAvg: 0, isPartial: false },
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
  it("matches full scan when reusing complete closedSnapshot incrementally across year boundary", () => {
    const csv =
      '\uFEFFID,Origen,"Fecha de creación"\n' +
      '1,Web,"15/01/2026, 09:00"\n' + // fuera de ventana en Ene 2027
      '2,Web,"10/02/2026, 10:00"\n' +
      '3,Web,"10/03/2026, 10:00"\n' +
      '4,Web,"10/04/2026, 10:00"\n' +
      '5,Web,"10/05/2026, 10:00"\n' +
      '6,Web,"10/06/2026, 10:00"\n' +
      '7,Web,"10/07/2026, 10:00"\n' +
      '8,Web,"10/08/2026, 10:00"\n' +
      '9,Web,"10/09/2026, 10:00"\n' +
      '10,Web,"10/10/2026, 10:00"\n' +
      '11,Web,"10/11/2026, 10:00"\n' +
      '12,Correo,"10/12/2026, 10:00"\n' +
      '13,Teléfono,"05/01/2027, 09:30"\n' +
      '14,Web,"12/01/2027, 14:15"\n';

    const jan27 = new Date(2027, 0, 15); // Ene 2027 -> Feb 2026..Ene 2027
    const full = computeYtdSummaryFromCsv(csv, jan27, null);
    assert.equal(full.summary.totalYtd, 13);
    assert.equal(full.summary.hasFullWindow, true);
    assert.ok(full.closedSnapshot);
    assert.equal(full.closedSnapshot.windowEndKey, "2027-01");
    assert.equal(full.closedSnapshot.hasFullClosedWindow, true);

    const incremental = computeYtdSummaryFromCsv(csv, jan27, full.closedSnapshot);
    assert.deepEqual(incremental.summary, full.summary);
  });

  it("rebuilds automatically when month advances from Dec to Jan and closedSnapshot is stale", () => {
    const csv =
      "ID;Origen;Fecha de creación\n" +
      "1;Web;15/01/2026 09:00\n" +
      "2;Web;10/02/2026 10:00\n" +
      "3;Teléfono;05/12/2026 11:00\n" +
      "4;Correo;02/01/2027 12:00\n";

    const dec26 = new Date(2026, 11, 20);
    const { closedSnapshot } = computeYtdSummaryFromCsv(csv, dec26, null);
    assert.equal(closedSnapshot?.windowEndKey, "2026-12");

    const jan27 = new Date(2027, 0, 10); // Ene 2027 -> debe excluir 2026-01
    const rebuilt = computeYtdSummaryFromCsv(csv, jan27, closedSnapshot);
    assert.equal(rebuilt.summary.totalYtd, 3);
    assert.equal(rebuilt.closedSnapshot?.windowEndKey, "2027-01");
    assert.deepEqual(
      rebuilt.summary.monthlyBreakdown.map((m) => m.key),
      ["2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"],
    );
  });

  it("does not reuse incomplete closedSnapshot so newly-added history is picked up automatically", () => {
    const partialCsv =
      "ID,Origen,Fecha de creación\n" +
      '1,Web,"05/01/2027, 09:30"\n';
    const fullCsv =
      "ID,Origen,Fecha de creación\n" +
      '10,Web,"10/02/2026, 10:00"\n' +
      '11,Correo,"10/12/2026, 10:00"\n' +
      '1,Web,"05/01/2027, 09:30"\n';

    const jan27 = new Date(2027, 0, 10);
    const first = computeYtdSummaryFromCsv(partialCsv, jan27, null);
    assert.equal(first.closedSnapshot?.hasFullClosedWindow, false);
    assert.equal(first.summary.totalYtd, 1);

    const second = computeYtdSummaryFromCsv(fullCsv, jan27, first.closedSnapshot);
    assert.equal(second.summary.totalYtd, 3);
    assert.equal(second.summary.windowStartKey, "2026-02");
  });

  it("returns insufficient-data state when CSV lacks creation date column", () => {
    const csv =
      "ID,Origen\n" +
      Array.from({ length: 24 }, (_, i) => `${i + 1},Web`).join("\n");

    const res = computeYtdSummaryFromCsv(csv, new Date(2026, 11, 28), null);
    assert.equal(res.closedSnapshot, null);
    assert.equal(res.summary.hasDateBreakdown, false);
    assert.equal(res.summary.hasFullWindow, false);
    assert.equal(res.summary.monthsElapsed, 0);
    assert.equal(res.summary.closedMonthsCount, 0);
    assert.equal(res.summary.totalYtd, 0);
    assert.equal(res.summary.monthlyAverage, 0);
    assert.deepEqual(res.summary.monthlyBreakdown, []);
    assert.deepEqual(res.summary.sourceBreakdown, []);
    assert.equal(res.summary.currentMonthProjection, null);
  });

  it("rebuilds snapshot when Origen column availability changes within the same month", () => {
    const dec26 = new Date("2026-12-28T12:00:00-03:00");
    const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
    const csvWithoutOrigin =
      "ID,Fecha de creación\n" +
      months.map((m, i) => `${i + 1},"10/${m}/2026, 10:00"`).join("\n");
    const csvWithOrigin =
      "ID,Origen,Fecha de creación\n" +
      months.map((m, i) => `${i + 1},Web,"10/${m}/2026, 10:00"`).join("\n");

    const first = computeYtdSummaryFromCsv(csvWithoutOrigin, dec26, null);
    assert.equal(first.closedSnapshot?.hasSourceCol, false);
    assert.equal(first.summary.totalYtd, 12);
    assert.deepEqual(first.summary.sourceBreakdown, []);

    // Se agrega columna Origen en el mismo mes -> no debe reutilizar el snapshot sin Origen
    const second = computeYtdSummaryFromCsv(csvWithOrigin, dec26, first.closedSnapshot);
    assert.equal(second.closedSnapshot?.hasSourceCol, true);
    assert.equal(second.summary.totalYtd, 12);
    assert.equal(second.summary.sourceBreakdown.length, 1);
    assert.equal(second.summary.sourceBreakdown[0].source, "Web");
    assert.equal(second.summary.sourceBreakdown[0].count, 12);
    assert.equal(second.summary.channelTrend6m.months.length, 6);

    // Se quita columna Origen en el mismo mes -> no debe arrastrar conteos viejos
    const third = computeYtdSummaryFromCsv(csvWithoutOrigin, dec26, second.closedSnapshot);
    assert.equal(third.closedSnapshot?.hasSourceCol, false);
    assert.deepEqual(third.summary.sourceBreakdown, []);
    assert.equal(third.summary.channelTrend6m.months.length, 0);
  });
});

describe("fetchAllViewPages pagination guard", () => {
  it("succeeds when page 50 terminates with null next_page_key", async () => {
    let calls = 0;
    const res = await fetchAllViewPages(96, 1000, async () => {
      calls += 1;
      return {
        ok: true,
        data: {
          status: "OK",
          metadata: calls === 1 ? [{ id: "incident_id", label: "ID" }] : undefined,
          data: [{ id: calls }],
          next_page_key: calls < 50 ? `p-${calls + 1}` : null,
        },
      };
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(calls, 50);
      assert.equal(res.rows.length, 50);
    }
  });

  it("fails explicitly when MAX_PAGES is reached with next_page_key still pending", async () => {
    let calls = 0;
    const res = await fetchAllViewPages(96, 1000, async () => {
      calls += 1;
      return {
        ok: true,
        data: {
          status: "OK",
          data: [{ id: calls }],
          next_page_key: `p-${calls + 1}`,
        },
      };
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(calls, 50);
      assert.match(res.error, /50/);
      assert.match(res.error, /incomplet/i);
    }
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

  it("handles year boundary rolling 6 closed months alongside rolling 12-month total", () => {
    const now = new Date(2027, 1, 15); // 15 Feb 2027 -> trend Ago 26..Ene 27, 12m Mar 26..Feb 27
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
    assert.equal(summary.totalYtd, 7); // Todos caen dentro de Mar 2026..Feb 2027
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

  it("validates persisted cache schemaVersion, windowEndKey and channelTrend6m presence", () => {
    const valid = {
      schemaVersion: YTD_SCHEMA_VERSION,
      report: {
        configured: true,
        viewId: null,
        sourceType: "export" as const,
        dataSource: "invgate" as const,
        fetchedAt: new Date().toISOString(),
        summary: computeYtdSummary([], [], new Date(2026, 11, 28)),
      },
      exportFingerprint: null,
      closedSnapshot: null,
      refreshAfterMs: Date.now() + 10000,
    };
    assert.equal(isValidPersistedReport(valid, "2026-12"), true);
    assert.equal(isValidPersistedReport(valid, "2027-01"), false);
    assert.equal(isValidPersistedReport({ ...valid, schemaVersion: 5 }, "2026-12"), false);
    assert.equal(
      isValidPersistedReport(
        {
          ...valid,
          report: {
            ...valid.report,
            summary: { ...valid.report.summary, channelTrend6m: undefined as never },
          },
        },
        "2026-12",
      ),
      false,
    );
  });

  it("reuses complete ClosedMonthsSnapshot in computeYtdSummaryFromCsv preserving channelTrend6m", () => {
    const csv =
      "ID,Origen,Fecha de creación\n" +
      '1,Web,"10/01/2026, 09:00"\n' +
      '2,Teléfono,"10/02/2026, 10:00"\n' +
      '3,Web,"10/03/2026, 10:00"\n' +
      '4,Web,"10/04/2026, 10:00"\n' +
      '5,Web,"10/05/2026, 10:00"\n' +
      '6,Web,"10/06/2026, 10:00"\n' +
      '7,Web,"10/07/2026, 10:00"\n' +
      '8,Web,"10/08/2026, 10:00"\n' +
      '9,Web,"10/09/2026, 10:00"\n' +
      '10,Web,"10/10/2026, 10:00"\n' +
      '11,Mail,"10/11/2026, 09:30"\n' +
      '12,Web,"10/12/2026, 09:30"\n';

    const dec26 = new Date(2026, 11, 20);
    const full = computeYtdSummaryFromCsv(csv, dec26, null);
    assert.ok(full.closedSnapshot);
    assert.equal(full.closedSnapshot.hasFullClosedWindow, true);

    const incremental = computeYtdSummaryFromCsv(csv, dec26, full.closedSnapshot);
    assert.deepEqual(incremental.summary.channelTrend6m, full.summary.channelTrend6m);
  });
});

describe("createReportRefreshCoordinator concurrency", () => {
  const makeCsv = (extraClosedRow: boolean): string => {
    const rows = [
      "ID,Origen,Fecha de creación",
      '1,Web,"10/01/2026, 10:00"',
      '2,Web,"10/02/2026, 10:00"',
      '3,Web,"10/03/2026, 10:00"',
      '4,Web,"10/04/2026, 10:00"',
      '5,Web,"10/05/2026, 10:00"',
      '6,Web,"10/06/2026, 10:00"',
      '7,Web,"10/07/2026, 10:00"',
      '8,Web,"10/08/2026, 10:00"',
      '9,Web,"10/09/2026, 10:00"',
      '10,Web,"10/10/2026, 10:00"',
      '11,Web,"10/11/2026, 10:00"',
      '12,Web,"10/12/2026, 10:00"',
    ];
    if (extraClosedRow) {
      rows.push('99,Web,"15/06/2026, 10:00"');
    }
    return rows.join("\n");
  };

  it("queues a single full rebuild when manual refreshes arrive during an in-flight incremental refresh", async () => {
    const now = new Date("2026-12-28T12:00:00-03:00");
    const seedParsed = computeYtdSummaryFromCsv(makeCsv(false), now, null);
    let stored = {
      schemaVersion: YTD_SCHEMA_VERSION,
      report: {
        configured: true,
        viewId: null,
        sourceType: "export" as const,
        dataSource: "invgate" as const,
        fetchedAt: now.toISOString(),
        summary: seedParsed.summary,
      },
      exportFingerprint: "/seed.csv",
      closedSnapshot: seedParsed.closedSnapshot,
      refreshAfterMs: 0,
    };

    const calls: Array<{ forceFullRebuild: boolean; prevTotal: number | null }> = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const updatedCsv = makeCsv(true);

    const run = createReportRefreshCoordinator({
      executeRefresh: async (prev, forceFullRebuild) => {
        calls.push({ forceFullRebuild, prevTotal: prev?.report.summary.totalYtd ?? null });
        if (calls.length === 1) {
          await firstGate;
        }
        const parsed = computeYtdSummaryFromCsv(
          updatedCsv,
          now,
          forceFullRebuild ? null : prev?.closedSnapshot,
        );
        return {
          schemaVersion: YTD_SCHEMA_VERSION,
          report: {
            configured: true,
            viewId: null,
            sourceType: "export" as const,
            dataSource: "invgate" as const,
            fetchedAt: now.toISOString(),
            summary: parsed.summary,
          },
          exportFingerprint: forceFullRebuild ? "/full.csv" : "/inc.csv",
          closedSnapshot: parsed.closedSnapshot,
          refreshAfterMs: now.getTime() + 60_000,
        };
      },
      getLatestValid: (fallback) => stored ?? fallback,
      persistValid: (next) => {
        stored = next;
      },
    });

    // 1. Arranca actualización incremental en vuelo
    const incPromise = run(stored, false);
    // 2. Dos refrescos manuales concurrentes mientras el incremental sigue en vuelo
    const manual1Promise = run(stored, true);
    const manual2Promise = run(stored, true);

    releaseFirst();
    const [incRes, manual1Res, manual2Res] = await Promise.all([
      incPromise,
      manual1Promise,
      manual2Promise,
    ]);

    assert.equal(calls.length, 2);
    assert.deepEqual(
      calls.map((c) => c.forceFullRebuild),
      [false, true],
    );
    // Incremental reutilizó snapshot (total 12); ambos manuales esperaron y coalescieron en el rebuild completo (total 13)
    assert.equal(incRes?.report.summary.totalYtd, 12);
    assert.equal(manual1Res?.report.summary.totalYtd, 13);
    assert.equal(manual2Res?.report.summary.totalYtd, 13);
    assert.equal(stored.report.summary.totalYtd, 13);
  });

  it("preserves the latest valid cache and returns the error when the queued full rebuild fails", async () => {
    const now = new Date("2026-12-28T12:00:00-03:00");
    const baseSummary = computeYtdSummary([], [], now);
    const initial = {
      schemaVersion: YTD_SCHEMA_VERSION,
      report: {
        configured: true,
        viewId: null,
        sourceType: "export" as const,
        dataSource: "invgate" as const,
        fetchedAt: "2026-12-28T10:00:00.000Z",
        summary: baseSummary,
      },
      exportFingerprint: "/old.csv",
      closedSnapshot: null,
      refreshAfterMs: 0,
    };
    const fromIncremental = {
      ...initial,
      report: { ...initial.report, fetchedAt: "2026-12-28T15:00:00.000Z" },
      exportFingerprint: "/newer.csv",
    };

    let stored = initial;
    let calls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const run = createReportRefreshCoordinator({
      executeRefresh: async (_prev, forceFullRebuild) => {
        calls += 1;
        if (!forceFullRebuild) {
          await firstGate;
          return fromIncremental;
        }
        return {
          report: {
            configured: true,
            viewId: null,
            sourceType: "export" as const,
            dataSource: "error" as const,
            errorMessage: "HTTP 502",
            fetchedAt: now.toISOString(),
            summary: baseSummary,
          },
          exportFingerprint: null,
          closedSnapshot: null,
          refreshAfterMs: 0,
        };
      },
      getLatestValid: (fallback) => stored ?? fallback,
      persistValid: (next) => {
        stored = next;
      },
    });

    const incPromise = run(initial, false);
    const manualPromise = run(initial, true);
    releaseFirst();

    const [incRes, manualRes] = await Promise.all([incPromise, manualPromise]);
    assert.equal(calls, 2);
    assert.equal(incRes?.exportFingerprint, "/newer.csv");
    assert.equal(manualRes?.report.dataSource, "error");
    assert.equal(manualRes?.report.errorMessage, "HTTP 502");
    // Debe conservar el caché válido más reciente (el del incremental), no volver al inicial
    assert.equal(stored.exportFingerprint, "/newer.csv");
    assert.ok(stored.refreshAfterMs > 0);
  });

  it("still executes the queued full rebuild if the in-flight incremental rejects", async () => {
    const now = new Date("2026-12-28T12:00:00-03:00");
    const baseSummary = computeYtdSummary([], [], now);
    const fullEnvelope = {
      schemaVersion: YTD_SCHEMA_VERSION,
      report: {
        configured: true,
        viewId: null,
        sourceType: "export" as const,
        dataSource: "invgate" as const,
        fetchedAt: now.toISOString(),
        summary: baseSummary,
      },
      exportFingerprint: "/recovered.csv",
      closedSnapshot: null,
      refreshAfterMs: now.getTime() + 60_000,
    };

    let stored: typeof fullEnvelope | null = null;
    let calls = 0;
    let rejectFirst!: (err: Error) => void;
    const firstGate = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject;
    });

    const run = createReportRefreshCoordinator({
      executeRefresh: async (_prev, forceFullRebuild) => {
        calls += 1;
        if (!forceFullRebuild) {
          await firstGate;
          return null;
        }
        return fullEnvelope;
      },
      getLatestValid: (fallback) => stored ?? fallback,
      persistValid: (next) => {
        stored = next;
      },
    });

    const incPromise = run(null, false).catch(() => null);
    const manualPromise = run(null, true);
    rejectFirst(new Error("network crash"));

    await incPromise;
    const manualRes = await manualPromise;
    assert.equal(calls, 2);
    assert.equal(manualRes?.report.dataSource, "invgate");
    assert.equal(manualRes?.exportFingerprint, "/recovered.csv");
    assert.equal(stored?.exportFingerprint, "/recovered.csv");
  });
});
