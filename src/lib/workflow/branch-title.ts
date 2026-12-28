/**
 * Parser del título del ticket padre de automatización.
 *
 * Formato observado en QA (tickets 317, 309, 299, 259):
 * "Automatización de Metro » BA » Ezeiza » TRISTAN SUAREZ - AGE GIROS (B1618)
 *  Fariña Antonio 188 (B1806CTD) CC_71025454"
 *
 * - Código de sucursal: paréntesis con 'B' + solo dígitos; los códigos postales
 *   (p.ej. B1806CTD) contienen letras y NO matchean.
 * - Nombre de sucursal: último tramo de jerarquía '»' antes del primer guion,
 *   normalizado a Title Case sin mapa manual de tildes (decisión de producto).
 * - displayName: etiqueta fija "Automatización Sucursal <código> <nombre>".
 *   Si algo no matchea, hace fallback al título crudo (los títulos son datos;
 *   el parser nunca debe romper la UI).
 */

import { normalizeForCompare } from "./labels";

export interface AutomationBranchInfo {
  branchCode: string | null;
  branchName: string | null;
  displayName: string;
}

/**
 * Limpieza de presentación validada con tickets reales de QA y producción:
 * elimina separadores zero-width (\u200b), decodifica entidades HTML observadas
 * y recorta espacios de borde (padres de producción traen títulos con
 * espacios iniciales, p.ej. ticket 77759).
 */
export function cleanInvGateTitle(rawTitle: string): string {
  return rawTitle.replaceAll("\u200b", "").replaceAll("&raquo;", "»").trim();
}

/** Conectores gramaticales que van en minúscula dentro del nombre (regla genérica de casing). */
const TITLE_CONNECTORS = new Set(["de", "del", "la", "las", "los", "el", "y"]);

export function toTitleCase(rawName: string): string {
  return rawName
    .trim()
    .split(/\s+/)
    .map((word, index) => {
      const lower = word.toLocaleLowerCase("es-AR");
      if (index > 0 && TITLE_CONNECTORS.has(lower)) {
        return lower;
      }
      return lower.charAt(0).toLocaleUpperCase("es-AR") + lower.slice(1);
    })
    .join(" ");
}

/**
 * Etiqueta corta del paso: texto previo al primer separador " - " del título.
 * Validado con títulos reales donde el separador viene rodeado de espacios
 * normales o no separables (\u00a0); \s+ cubre ambos casos.
 */
export function parseStepLabel(cleanedTitle: string): string {
  const match = /^\s*(.+?)\s+-\s+/.exec(cleanedTitle);
  if (!match) {
    return cleanedTitle.trim();
  }
  return match[1].trim();
}

/**
 * Código de sucursal: primera letra A–Z EXCEPTO I y O (esas letras corresponden
 * a otros tipos de solicitud), seguida de dígitos. Ejemplos: B0035 (sucursal),
 * C4932 (colegio). No matchea el CPA (p.ej. B1806CTD), que lleva letras después
 * de los dígitos.
 */
const BRANCH_CODE_SRC = "[A-HJ-NP-Z]\\d+";
/** Código entre paréntesis: "(B0035)" / "(C4932)" / "(b0585)" (case-insensitive). */
const BRANCH_CODE_PAREN_RE = new RegExp(`\\((${BRANCH_CODE_SRC})\\)`, "i");
/** Código sin paréntesis tras "sucursal": "sucursal B0091". */
const BRANCH_CODE_SUCURSAL_RE = new RegExp(
  `\\bsucursal\\s+(${BRANCH_CODE_SRC})\\b`,
  "i",
);
/** Prefijo de padre con sucursal: "AUTSUC GLEW (B0101)" / "AUTSUC Colegio (C4932)". */
const AUTSUC_BRANCH_PREFIX_RE = new RegExp(
  `^AUTSUC\\s+.+?\\(${BRANCH_CODE_SRC}\\)\\s*`,
  "i",
);
/** "AUTSUC <nombre> (<código>)" → grupo 1 = nombre, grupo 2 = código. */
const AUTSUC_NAME_RE = new RegExp(
  `^AUTSUC\\s+(.+?)\\s*\\((${BRANCH_CODE_SRC})\\)`,
  "i",
);
/** Referencia embebida al ticket padre: "#84909" o "#(84909)". */
const EMBEDDED_PARENT_REF_RE = /#\(?\d+\)?/g;
/** Fecha en prosa embebida: "7 oct 2026", "25 sep 2026". */
const EMBEDDED_PROSE_DATE_RE =
  /\b\d{1,2}\s+(?:ene|feb|mar|abr|may|jun|jul|ago|sept?|oct|nov|dic|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\w*\.?\s+\d{4}\b/gi;
/** Fecha ISO embebida: "2026-10-07". */
const EMBEDDED_ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;

/**
 * Quita del título las referencias embebidas al proceso (2026-10): prefijo
 * "AUTSUC <sucursal> (B####)", id del padre "#<id>" y la fecha estimada. El
 * workflow nuevo las incluye tanto en el padre como en los hijos.
 */
export function stripAutomationEmbeddedRefs(title: string): string {
  return cleanInvGateTitle(title)
    .replace(AUTSUC_BRANCH_PREFIX_RE, " ")
    .replace(EMBEDDED_PARENT_REF_RE, " ")
    .replace(EMBEDDED_PROSE_DATE_RE, " ")
    .replace(EMBEDDED_ISO_DATE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const MONTHS_ES = [
  "ene",
  "feb",
  "mar",
  "abr",
  "may",
  "jun",
  "jul",
  "ago",
  "sep",
  "oct",
  "nov",
  "dic",
];

/**
 * Fecha estimada de implementación embebida en el título del padre
 * ("AUTSUC GLEW (B0101) 2026-10-07" → "7 oct 2026") o en prosa en un hijo.
 */
export function parseEstimatedEndFromTitle(title: string): string | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(title);
  if (iso) {
    const monthIndex = Number(iso[2]) - 1;
    if (monthIndex >= 0 && monthIndex < 12) {
      return `${Number(iso[3])} ${MONTHS_ES[monthIndex]} ${iso[1]}`;
    }
  }

  const prose = /\b(\d{1,2})\s+([a-zA-Záéíóúñ]{3,})\.?\s+(\d{4})\b/i.exec(
    title,
  );
  if (prose) {
    return `${Number(prose[1])} ${prose[2].slice(0, 3).toLowerCase()} ${prose[3]}`;
  }

  return null;
}

/** Meses en español (normalizados sin acentos) → índice 0-11. */
const MONTH_INDEX: Readonly<Record<string, number>> = {
  enero: 0,
  ene: 0,
  febrero: 1,
  feb: 1,
  marzo: 2,
  mar: 2,
  abril: 3,
  abr: 3,
  mayo: 4,
  may: 4,
  junio: 5,
  jun: 5,
  julio: 6,
  jul: 6,
  agosto: 7,
  ago: 7,
  septiembre: 8,
  setiembre: 8,
  sep: 8,
  sept: 8,
  octubre: 9,
  oct: 9,
  noviembre: 10,
  nov: 10,
  diciembre: 11,
  dic: 11,
};

/**
 * Fecha estimada de implementación embebida en el título, como epoch en
 * segundos (UTC). Prioriza el formato ISO de los padres AUTSUC
 * ("AUTSUC GLEW (B0101) 2026-10-07") y cae a la prosa en español. Devuelve null
 * si no hay una fecha válida.
 */
export function parseEstimatedEndEpoch(title: string): number | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(title);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return Math.floor(Date.UTC(year, month - 1, day) / 1000);
    }
  }

  const prose = /\b(\d{1,2})\s+([a-zA-Záéíóúñ]{3,})\.?\s+(\d{4})\b/i.exec(
    title,
  );
  if (prose) {
    const day = Number(prose[1]);
    const key = normalizeForCompare(prose[2]);
    const month = MONTH_INDEX[key] ?? MONTH_INDEX[key.slice(0, 3)];
    const year = Number(prose[3]);
    if (month !== undefined && day >= 1 && day <= 31) {
      return Math.floor(Date.UTC(year, month, day) / 1000);
    }
  }

  return null;
}

export function parseAutomationBranchTitle(
  cleanedTitle: string,
): AutomationBranchInfo {
  // Producción (2026-09, workflow AUTSUC): "AUTSUC Luis Guillón (B0106)
  // 2026-09-25" — código entre paréntesis, nombre previo al parentesis.
  // Histórico QA: código entre paréntesis después del nombre jerarquizado
  // ("... AGE GIROS (B1618) Fariña Antonio 188 ...").
  // Producción pre-AUTSUC: código sin paréntesis después de "sucursal"
  // ("Automatización de sucursal B0091").
  const rawCode =
    BRANCH_CODE_PAREN_RE.exec(cleanedTitle)?.[1] ??
    BRANCH_CODE_SUCURSAL_RE.exec(cleanedTitle)?.[1] ??
    null;
  // Normaliza el código a mayúsculas para el display ("(b0585)" → "B0585").
  const branchCode = rawCode ? rawCode.toUpperCase() : null;

  let branchName: string | null = null;
  const lastSeparatorIndex = cleanedTitle.lastIndexOf("\u00bb");
  if (lastSeparatorIndex !== -1) {
    const trailingSegment = cleanedTitle.slice(lastSeparatorIndex + 1);
    const dashIndex = trailingSegment.indexOf("-");
    if (dashIndex !== -1) {
      const rawName = trailingSegment.slice(0, dashIndex).trim();
      if (rawName.length > 0) {
        branchName = toTitleCase(rawName);
      }
    }
  }

  if (branchName === null) {
    // Workflow AUTSUC: "AUTSUC Luis Guillón (B0106) ..." → nombre previo al
    // paréntesis del código ("AUTSUC " incluido).
    const autsucMatch = AUTSUC_NAME_RE.exec(cleanedTitle);
    if (autsucMatch) {
      branchName = toTitleCase(autsucMatch[1]);
    }
  }

  if (branchName === null && branchCode !== null) {
    // "Automatización de sucursal B0168 - Libertad" → nombre tras el guion
    // posterior al código. Usamos el código crudo (tal cual aparece en el
    // título) para localizarlo aunque venga en minúsculas.
    const codeIndex = rawCode ? cleanedTitle.indexOf(rawCode) : -1;
    if (codeIndex !== -1) {
      const afterCode = cleanedTitle.slice(codeIndex + rawCode!.length);
      const dashMatch = /^\s*-\s+(\S.*)$/.exec(afterCode);
      if (dashMatch) {
        branchName = toTitleCase(dashMatch[1].trim());
      }
    }
  }

  let displayName: string;
  if (branchCode !== null && branchName !== null) {
    displayName = `Automatización Sucursal ${branchCode} ${branchName}`;
  } else if (branchCode !== null) {
    displayName = `Automatización Sucursal ${branchCode}`;
  } else if (branchName !== null) {
    displayName = branchName;
  } else {
    displayName = cleanedTitle;
  }

  return { branchCode, branchName, displayName };
}

/**
 * Display name final de una automatización:
 * - Títulos con nombre propio (formato QA) → parseAutomationBranchTitle.
 * - Títulos solo con código (formato producción "Automatización de
 *   sucursal B0168") + nombre obtenido de otra fuente (description del
 *   padre) → "<título> · <Nombre>" en Title Case.
 * - Sin ninguna fuente → título crudo (el parser nunca rompe la UI).
 */
export function buildAutomationDisplayName(
  cleanedTitle: string,
  fallbackBranchName: string | null,
): string {
  const info = parseAutomationBranchTitle(cleanedTitle);
  if (info.branchName !== null || fallbackBranchName === null) {
    return info.displayName;
  }
  // Dedupe (2026-09): los títulos de producción ya pueden traer el nombre
  // ("Automatización de sucursal B0168 - Libertad"); no lo repitamos si el
  // título (normalizado) ya lo menciona.
  const nameNormalized = normalizeForCompare(fallbackBranchName);
  if (
    nameNormalized &&
    normalizeForCompare(cleanedTitle).includes(nameNormalized)
  ) {
    return info.displayName;
  }
  return info.branchCode !== null
    ? `${cleanedTitle} · ${fallbackBranchName}`
    : fallbackBranchName;
}
