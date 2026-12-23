import {
  listActiveAutomationParentsNeedingStage,
} from "./parent-history";
import {
  invalidateAutomationDetail,
  resolveAutomationDetail,
} from "./resolver";

/**
 * Backfill de la etapa actual para automatizaciones activas que nunca la
 * computaron (p. ej. casos que nadie abrió) o que se movieron desde el último
 * cómputo. Reusa el pipeline de detalle (misma resolución de nodos + persistencia)
 * con concurrencia acotada y un guard de intervalo para no castigar InvGate.
 */

const BACKFILL_CONCURRENCY = 4;
const BACKFILL_INTERVAL_MS = 10 * 60_000;

let inflight: Promise<StageBackfillResult> | null = null;
let lastRunAt = 0;

export interface StageBackfillResult {
  candidates: number;
  updated: number;
  failed: number;
  /** true si se salteó por el guard de intervalo o por corrida en vuelo. */
  skipped: boolean;
}

const NOOP_RESULT: StageBackfillResult = {
  candidates: 0,
  updated: 0,
  failed: 0,
  skipped: true,
};

export async function backfillAutomationStages(
  options: { force?: boolean; limit?: number } = {},
): Promise<StageBackfillResult> {
  if (inflight) {
    return inflight;
  }
  if (!options.force && Date.now() - lastRunAt < BACKFILL_INTERVAL_MS) {
    return NOOP_RESULT;
  }

  const candidates = listActiveAutomationParentsNeedingStage(options.limit);
  if (candidates.length === 0) {
    lastRunAt = Date.now();
    return { candidates: 0, updated: 0, failed: 0, skipped: false };
  }

  let promise!: Promise<StageBackfillResult>;
  promise = (async () => {
    const queue = [...candidates];
    let updated = 0;
    let failed = 0;

    const worker = async (): Promise<void> => {
      for (;;) {
        const automationId = queue.shift();
        if (automationId === undefined) return;
        try {
          // Forzar cómputo fresco aunque haya snapshot persistido.
          invalidateAutomationDetail(automationId);
          const result = await resolveAutomationDetail(automationId);
          if (result.ok) updated += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(BACKFILL_CONCURRENCY, queue.length) },
      () => worker(),
    );
    await Promise.all(workers);

    lastRunAt = Date.now();
    console.log(
      `[automatizaciones] backfill de etapas: ${updated} actualizadas, ${failed} fallidas de ${candidates.length} candidatas`,
    );
    return { candidates: candidates.length, updated, failed, skipped: false };
  })();

  inflight = promise;
  try {
    return await promise;
  } finally {
    if (inflight === promise) {
      inflight = null;
    }
  }
}
