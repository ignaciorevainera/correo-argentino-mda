export interface PatchDecisionInput {
  overlapCrossed: boolean;
  prevCritical: boolean;
  postCritical: boolean;
  operatorId: number | null | undefined;
  matchesStatusFilter: boolean;
  activeSort: string;
}

/**
 * Decide si una edición de celda puede resolverse con patch dirigido o si
 * obliga a reconstruir la vista mensual completa.
 */
export function shouldRebuildAfterCellEdit(
  input: PatchDecisionInput,
): boolean {
  return (
    input.overlapCrossed ||
    input.prevCritical !== input.postCritical ||
    input.operatorId == null ||
    !input.matchesStatusFilter ||
    input.activeSort === "entry-time"
  );
}
