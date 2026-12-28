import { getCleanBase } from "./baseUrl";

export interface NavItem {
  href: string;
  label: string;
  icon: string;
  children?: NavItem[];
  parentLabel?: string;
  nested?: boolean;
}

export interface NavSection {
  id: string;
  label: string;
  items: NavItem[];
}

export const navSections: NavSection[] = [
  {
    id: "supervision",
    label: "Supervisión",
    items: [
      {
        href: "/supervision",
        label: "Supervisión",
        icon: "boxicons:shield-quarter-filled",
        children: [
          {
            href: "/supervision/cronograma",
            label: "Cronograma",
            icon: "boxicons:calendar-filled",
          },
          {
            href: "/supervision/calidad-operadores",
            label: "Calidad de operadores",
            icon: "boxicons:bar-chart-big-filled",
          },
          {
            href: "/supervision/asignacion-autogestiones",
            label: "Asignación de autogestiones",
            icon: "boxicons:git-branch-filled",
          },
          {
            href: "/supervision/autogestiones-metricas",
            label: "Métricas de autogestiones",
            icon: "boxicons:chart-line-filled",
          },
          {
            href: "/supervision/asistencia",
            label: "Control de asistencia",
            icon: "boxicons:clock-filled",
          },
        ],
      },
    ],
  },
  {
    id: "accesos-rapidos",
    label: "Accesos rápidos",
    items: [
      {
        href: "/titulos",
        label: "Títulos",
        icon: "boxicons:list-ul-filled",
      },
      {
        href: "/oficinas",
        label: "Oficinas",
        icon: "boxicons:building-house-filled",
        children: [
          {
            href: "/oficinas/estadisticas",
            label: "Estadísticas",
            icon: "boxicons:bar-chart-big-filled",
          },
          {
            href: "/oficinas/estructura",
            label: "Estructura de red",
            icon: "boxicons:network-chart-filled",
          },
        ],
      },
      {
        href: "/inventario-terminales",
        label: "Terminales",
        icon: "boxicons:desktop-filled",
        children: [
          {
            href: "/inventario-terminales/estadisticas",
            label: "Estadísticas",
            icon: "boxicons:pie-chart-alt-filled",
          },
        ],
      },
      {
        href: "/recursos",
        label: "Recursos",
        icon: "boxicons:folder-filled",
      },
      {
        href: "/mesas-de-ayuda",
        label: "Mesas de Ayuda",
        icon: "boxicons:headphone-mic-filled",
      },
      {
        href: "/base-conocimiento",
        label: "Base de Conocimiento",
        icon: "boxicons:book-bookmark-filled",
      },
      {
        href: "/automatizaciones",
        label: "Automatizaciones",
        icon: "boxicons:rocket-filled",
      },
      {
        href: "/reportes",
        label: "Métricas",
        icon: "boxicons:bar-chart-big-filled",
        children: [
          {
            href: "/reportes",
            label: "Dashboard General",
            icon: "boxicons:grid-filled",
          },
          {
            href: "/reportes/categorias",
            label: "Árbol de Categorías",
            icon: "boxicons:network-chart-filled",
          },
          {
            href: "/reportes/mesas",
            label: "Flujo de Mesas",
            icon: "boxicons:dashboard-filled",
          },
          {
            href: "/reportes/solicitudes-ytd",
            label: "Solicitudes (12 meses)",
            icon: "boxicons:trending-up",
          },
          {
            href: "/reportes/workflows",
            label: "Workflows de Proceso",
            icon: "boxicons:git-repo-forked-filled",
          },
        ],
      },
    ],
  },
  {
    id: "herramientas",
    label: "Herramientas",
    items: [
      {
        href: "/buscador-usuarios",
        label: "Buscador de usuarios",
        icon: "boxicons:user-search-filled",
      },
      {
        href: "/generador-firmas",
        label: "Generador de firmas",
        icon: "boxicons:pencil-draw-filled",
      },
    ],
  },
  {
    id: "admin",
    label: "Administración",
    items: [
      {
        href: "/admin",
        label: "Administración",
        icon: "boxicons:cog-filled",
        children: [
          {
            href: "/admin/contactos",
            label: "Contactos",
            icon: "boxicons:phone-filled",
          },
          {
            href: "/admin/recursos",
            label: "Recursos",
            icon: "boxicons:link-filled",
          },
          {
            href: "/admin/usuarios",
            label: "Usuarios",
            icon: "boxicons:group-filled",
            children: [
              {
                href: "/admin/usuarios/estadisticas",
                label: "Estadísticas",
                icon: "boxicons:pie-chart-alt-filled",
              },
            ],
          },
          {
            href: "/admin/auditoria",
            label: "Auditoría",
            icon: "boxicons:history-filled",
          },
          {
            href: "/admin/papelera",
            label: "Papelera",
            icon: "boxicons:trash-filled",
          },
          {
            href: "/admin/invgate/ubicaciones",
            label: "Ubicaciones InvGate",
            icon: "boxicons:location-alt-filled",
          },
          {
            href: "/admin/invgate/tipos-oficina",
            label: "Diferencias de tipo",
            icon: "boxicons:info-circle",
          },
          {
            href: "/admin/oficinas/edificios",
            label: "Agrupación de oficinas",
            icon: "boxicons:building-house-filled",
          },
          {
            href: "/admin/usuarios-sin-ubicacion",
            label: "Usuarios sin ubicación",
            icon: "boxicons:user-x-filled",
          },
          {
            href: "/admin/automatizaciones/etapas",
            label: "Etapas Workflow",
            icon: "boxicons:list-ul-filled",
          },
          {
            href: "/admin/feedback",
            label: "Sugerencias y Reportes",
            icon: "boxicons:mail-open-filled",
          },
          {
            href: "/admin/calidad/calibracion",
            label: "Calibración de Calidad IA",
            icon: "boxicons:slider-alt-filled",
          },
        ],
      },
    ],
  },
];

export function getSectionTitle(pathname: string): string {
  // Flatten items
  const allItems: NavItem[] = [];
  navSections.forEach((section) => {
    section.items.forEach((item) => {
      allItems.push(item);
      if (item.children) {
        item.children.forEach((child) => {
          allItems.push({ ...child, parentLabel: item.label });
        });
      }
    });
  });

  // Normalize pathname relative to BASE_URL
  const cleanBase = getCleanBase();
  let relativePath = pathname;
  if (pathname.startsWith(cleanBase)) {
    relativePath = "/" + pathname.slice(cleanBase.length);
  } else if (pathname === cleanBase.slice(0, -1)) {
    relativePath = "/";
  }

  // Normalize pathname to remove trailing slash if present (except for root)
  const normalizedPath =
    relativePath === "/" ? relativePath : relativePath.replace(/\/$/, "");

  // Find exact match first
  const exactMatch = allItems.find((item) => item.href === normalizedPath);
  if (exactMatch) return exactMatch.label;

  // Find prefix match (avoiding "/")
  const prefixMatch = allItems
    .filter((item) => item.href !== "/")
    .find((item) => normalizedPath.startsWith(item.href));

  if (prefixMatch) return prefixMatch.label;

  // Default cases
  if (normalizedPath === "/") return "Portal MDA";
  if (normalizedPath === "/login") return "Iniciar sesión";

  return "";
}

export function getResolvedPathname(request: Request, url: URL): string {
  const pathname = url.pathname;
  if (pathname.startsWith("/_server-islands/")) {
    const referer = request.headers.get("referer");
    if (referer) {
      try {
        const refererUrl = new URL(referer);
        return refererUrl.pathname;
      } catch (e) {}
    }
  }
  return pathname;
}

export function getResolvedSearchParams(
  request: Request,
  url: URL,
): URLSearchParams {
  const pathname = url.pathname;
  if (pathname.startsWith("/_server-islands/")) {
    const referer = request.headers.get("referer");
    if (referer) {
      try {
        const refererUrl = new URL(referer);
        return refererUrl.searchParams;
      } catch (e) {}
    }
  }
  return url.searchParams;
}

// En server islands el request apunta a /_server-islands/...; el permiso real
// corresponde a la pagina padre (header Referer). Devuelve el pathname del
// referer normalizado a ruta relativa, o el pathname original si no es una
// island (mantiene deny-by-default para pedidos directos sin referer).
export function getIslandEffectivePathname(
  pathname: string,
  referer: string | null,
): string {
  if (!pathname.toLowerCase().startsWith("/_server-islands/")) return pathname;
  if (!referer) return pathname;
  try {
    const refererPath = new URL(referer).pathname;
    const cleanBase = getCleanBase();
    if (refererPath.startsWith(cleanBase)) {
      return "/" + refererPath.slice(cleanBase.length);
    }
    if (refererPath === cleanBase.slice(0, -1)) return "/";
    return refererPath;
  } catch {
    return pathname;
  }
}
