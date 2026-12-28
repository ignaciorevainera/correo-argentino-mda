import "dotenv/config";
import {
  getAutomationParentsDataAsOf,
  invalidateActiveAutomationParentStageFreshness,
  listActiveAutomationParentsNeedingStage,
} from "@lib/workflow/parent-history";
import { backfillAutomationStages } from "@lib/workflow/stage-backfill";

/**
 * Backfill one-time de la etapa actual (`automation_parents.current_stage_*`)
 * para automatizaciones activas que nunca la computaron o que se movieron
 * desde el último cómputo. Reusa el pipeline de detalle (mismo criterio que el
 * backfill en background tras el scan de discovery).
 *
 * DRY-RUN por defecto: lista candidatos sin escribir. `--apply` resuelve cada
 * caso (links + bulk + nodos) y persiste la etapa. `--reset` (junto a
 * `--apply`) invalida solo la marca de frescura de los activos elegibles
 * (conservando la etapa persistida hasta el recálculo) para recomputar con una
 * definición nueva de `currentStageOf`; los casos finalizados no se tocan.
 * Idempotente.
 *
 * Uso:
 *   npx tsx scripts/backfill-automation-stages.mts            # dry-run
 *   npx tsx scripts/backfill-automation-stages.mts --apply
 *   npx tsx scripts/backfill-automation-stages.mts --apply --reset
 *   npx tsx scripts/backfill-automation-stages.mts --apply --limit=50
 */
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const reset = args.includes("--reset");
const limitArg = Number.parseInt(
  args.find((arg) => arg.startsWith("--limit="))?.slice(8) ?? "",
 10,
);
const limit = Number.isInteger(limitArg) && limitArg > 0 ? limitArg : 500;

async function main(): Promise<void> {
  console.log(
    `Backfill de etapas — ${apply ? "APPLY" : "DRY-RUN (no escribe)"}${
      reset ? " · RESET" : ""
    }`,
  );

  if (reset) {
    if (!apply) {
      console.log(
        "El reset requiere --apply: no se modifica la DB en dry-run.",
      );
      return;
    }
    const invalidated = invalidateActiveAutomationParentStageFreshness();
    console.log(
      `Frescura invalidada para ${invalidated} activos sin cierre local (se conservan las etapas hasta el recálculo).`,
    );
  }

  const candidates = listActiveAutomationParentsNeedingStage(limit);
  const dataAsOf = getAutomationParentsDataAsOf();
  console.log(`Candidatos activos: ${candidates.length}`);
  if (dataAsOf) {
    console.log(`Datos al: ${new Date(dataAsOf * 1000).toISOString()}`);
  }

  if (candidates.length === 0) {
    console.log("Sin candidatos: todas las activas tienen etapa al día.");
    return;
  }

  if (!apply) {
    console.log("IDs:", candidates.join(", "));
    console.log("Ejecutá con --apply para computar y persistir las etapas.");
    return;
  }

  const result = await backfillAutomationStages({ force: true, limit });
  console.log(
    `Resultado: ${result.updated} actualizadas, ${result.failed} fallidas de ${result.candidates} candidatas.`,
  );
  const remaining = listActiveAutomationParentsNeedingStage(limit).length;
  if (remaining > 0) {
    console.log(
      `Quedan ${remaining} candidatas pendientes: volvé a correr el script para completarlas.`,
    );
  }
}

void main().catch((error) => {
  console.error("ERROR:", error instanceof Error ? error.message : error);
  process.exit(1);
});
