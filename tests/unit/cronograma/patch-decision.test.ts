import { describe, expect, it } from "vitest";
import { shouldRebuildAfterCellEdit } from "@/components/cronograma/lib/patchDecision";

const base = {
  overlapCrossed: false,
  prevCritical: false,
  postCritical: false,
  operatorId: 12,
  matchesStatusFilter: true,
  activeSort: "alpha",
};

describe("shouldRebuildAfterCellEdit (#304)", () => {
  it("permite patch dirigido en el caso normal", () => {
    expect(shouldRebuildAfterCellEdit(base)).toBe(false);
  });

  it("reconstruye cuando se cruza el límite de solapamiento de licencias", () => {
    expect(
      shouldRebuildAfterCellEdit({ ...base, overlapCrossed: true }),
    ).toBe(true);
  });

  it("reconstruye cuando el operador no tiene id", () => {
    expect(
      shouldRebuildAfterCellEdit({ ...base, operatorId: null }),
    ).toBe(true);
  });

  it("reconstruye cuando aparece o desaparece el badge de violación", () => {
    expect(
      shouldRebuildAfterCellEdit({ ...base, prevCritical: true }),
    ).toBe(true);
    expect(
      shouldRebuildAfterCellEdit({ ...base, postCritical: true }),
    ).toBe(true);
  });

  it("reconstruye si la fila deja de pertenecer al filtro activo", () => {
    expect(
      shouldRebuildAfterCellEdit({ ...base, matchesStatusFilter: false }),
    ).toBe(true);
  });

  it("reconstruye con orden por entrada", () => {
    expect(
      shouldRebuildAfterCellEdit({ ...base, activeSort: "entry-time" }),
    ).toBe(true);
  });
});
