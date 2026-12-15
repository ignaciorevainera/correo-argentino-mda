// tests/command-palette-search.spec.ts
//
// La command palette (Ctrl+K) debe unificar búsquedas locales: usuarios,
// terminales (hostname / IPv4) y oficinas (NIS), además de las fuentes
// InvGate existentes. Cada resultado navega a su página con el filtro
// prefilleado.
import "dotenv/config";
import { test, expect } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db } from "../src/db/index";
import {
  employees,
  terminals,
  offices,
  provinces,
} from "../src/db/schema";
import { normalizeSearchValue } from "../src/lib/clientSearch";
import {
  createTestUserAndSession,
  cleanupTestUser,
  setSessionCookie,
  type TestUser,
} from "./helpers/auth";

const suffix = Date.now().toString(36);
const DNI = `CP${suffix}`;
const USERNAME = `cpuser${suffix}`;
const FULLNAME = `Command Palette Test ${suffix}`;
const OFFICE_CODE = `CPNIS${suffix}`;
const OFFICE_NAME = `Oficina Command Palette ${suffix}`;
// El hostname contiene el NIS como prefijo, igual que en el caso real
// ("B0900w101"): así la búsqueda por NIS devuelve oficina y terminales.
const HOSTNAME = `${OFFICE_CODE}W101`;
const IP = `10.99.${suffix.length}.${(suffix.charCodeAt(0) ?? 0) % 200}`;

/** Los endpoints locales compilan on-demand en dev; holgura para el debounce + fetch. */
const RESULT = { timeout: 15_000 } as const;

let testUser: TestUser;
let provinceCode: string | null = null;

test.describe("Command palette: búsqueda local unificada", () => {
  test.beforeAll(async () => {
    testUser = await createTestUserAndSession("admin");

    const [province] = await db
      .select({ code: provinces.code })
      .from(provinces)
      .limit(1);
    provinceCode = province?.code ?? null;

    await db.insert(employees).values({
      dni: DNI,
      username: USERNAME,
      fullname: FULLNAME,
    });

    if (provinceCode) {
      await db.insert(offices).values({
        code: OFFICE_CODE,
        name: OFFICE_NAME,
        type: "SUCURSAL",
        provinceCode,
        address: "CALLE TEST 123",
        searchableText: normalizeSearchValue(
          `${OFFICE_CODE} ${OFFICE_NAME} CALLE TEST 123`,
        ),
      });
    }

    await db.insert(terminals).values({
      hostname: HOSTNAME,
      ipAddress: IP,
      nis: provinceCode ? OFFICE_CODE : null,
      searchableText: normalizeSearchValue(`${HOSTNAME} ${IP}`),
    });
  });

  test.afterAll(async () => {
    await db.delete(terminals).where(eq(terminals.hostname, HOSTNAME));
    if (provinceCode) {
      await db.delete(offices).where(eq(offices.code, OFFICE_CODE));
    }
    await db.delete(employees).where(eq(employees.dni, DNI));
    if (testUser) {
      await cleanupTestUser(testUser.userId, testUser.sessionId);
    }
  });

  test.beforeEach(async ({ context }) => {
    await setSessionCookie(context, testUser.signedSessionId);
  });

  async function openPalette(page: any) {
    await page.goto("/");
    await page.keyboard.press("Control+k");
    await expect(page.locator("#command-palette-input")).toBeVisible();
  }

  test("encuentra un usuario por DNI y enlaza al buscador con el filtro", async ({
    page,
  }) => {
    await openPalette(page);
    await page.locator("#command-palette-input").fill(DNI);

    const userSection = page.locator("#command-palette-user-section");
    await expect(userSection).toBeVisible(RESULT);
    const link = userSection.getByRole("link", { name: new RegExp(DNI) });
    await expect(link).toBeVisible(RESULT);
    await link.click();

    await expect(page).toHaveURL(new RegExp(`/buscador-usuarios\\?q=${USERNAME}`));
    await expect(page.locator("#search-input")).toHaveValue(USERNAME);
    await expect(page.getByText(FULLNAME).first()).toBeVisible(RESULT);
  });

  test("encuentra una terminal por hostname y enlaza al inventario", async ({
    page,
  }) => {
    await openPalette(page);
    await page.locator("#command-palette-input").fill(HOSTNAME);

    const termSection = page.locator("#command-palette-term-section");
    await expect(termSection).toBeVisible(RESULT);
    const link = termSection.getByRole("link", { name: new RegExp(HOSTNAME) });
    await expect(link).toBeVisible(RESULT);
    await link.click();

    await expect(page).toHaveURL(/inventario-terminales\?/);
    await expect(page.locator("#terminal-search")).toHaveValue(HOSTNAME);
  });

  test("encuentra una terminal por IPv4", async ({ page }) => {
    await openPalette(page);
    await page.locator("#command-palette-input").fill(IP);

    const termSection = page.locator("#command-palette-term-section");
    await expect(termSection).toBeVisible(RESULT);
    const link = termSection.getByRole("link", { name: new RegExp(HOSTNAME) });
    await expect(link).toBeVisible(RESULT);
  });

  test("encuentra una oficina por NIS y enlaza al directorio", async ({
    page,
  }) => {
    test.skip(!provinceCode, "Requiere provincias sembradas");
    await openPalette(page);
    await page.locator("#command-palette-input").fill(OFFICE_CODE);

    const officeSection = page.locator("#command-palette-office-section");
    await expect(officeSection).toBeVisible(RESULT);

    // La oficina (NIS exacto) debe quedar por encima de las terminales que
    // contienen el NIS en su hostname.
    const termSection = page.locator("#command-palette-term-section");
    await expect(termSection).toBeVisible(RESULT);
    const officeBox = await officeSection.boundingBox();
    const termBox = await termSection.boundingBox();
    expect(officeBox).not.toBeNull();
    expect(termBox).not.toBeNull();
    expect(officeBox!.y).toBeLessThan(termBox!.y);

    const link = officeSection.getByRole("link", {
      name: new RegExp(OFFICE_NAME),
    });
    await expect(link).toBeVisible(RESULT);
    await link.click();

    await expect(page).toHaveURL(new RegExp(`/oficinas\\?search=${OFFICE_CODE}`));
    await expect(page.locator("#office-search")).toHaveValue(OFFICE_CODE);
  });
});
