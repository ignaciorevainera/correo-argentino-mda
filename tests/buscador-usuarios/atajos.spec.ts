import "dotenv/config";
import { test, expect } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/index";
import { employees } from "../../src/db/schema";
import {
  cleanupTestUser,
  createTestUserAndSession,
  setSessionCookie,
  type TestUser,
} from "../helpers/auth";

const suffix = Date.now().toString(36);
const DNI = `ATJ${suffix}`;
const USERNAME = `atjuser${suffix}`;
const FULLNAME = `Atajos Buscador ${suffix}`;

const RESULT = { timeout: 15_000 } as const;

let testUser: TestUser;

test.describe("Buscador de usuarios: copiar todo e historial reciente", () => {
  test.beforeAll(async () => {
    testUser = await createTestUserAndSession("admin");
    await db.insert(employees).values({
      dni: DNI,
      username: USERNAME,
      fullname: FULLNAME,
    });
  });

  test.afterAll(async () => {
    await db.delete(employees).where(eq(employees.dni, DNI));
    if (testUser) {
      await cleanupTestUser(testUser.userId, testUser.sessionId);
    }
  });

  test.beforeEach(async ({ context }) => {
    await setSessionCookie(context, testUser.signedSessionId);
  });

  test('"Copiar todo" arma el bloque con usuario, nombre, DNI e interno', async ({
    page,
  }) => {
    await page.goto("/buscador-usuarios", { waitUntil: "domcontentloaded" });
    // initSearchState enfoca el input al inicializar: garantiza listeners listos.
    await expect(page.locator("#search-input")).toBeFocused(RESULT);
    await page.fill("#search-input", DNI);
    await page.waitForSelector("#results-grid > *", RESULT);

    const btn = page.locator(".user-card-copiar-todo-btn").first();
    await expect(btn).toBeVisible(RESULT);

    const expected = [
      `Usuario: ${USERNAME}`,
      `Nombre: ${FULLNAME}`,
      `DNI: ${DNI}`,
      `Interno: -`,
    ].join("\n");

    await expect(btn).toHaveAttribute("data-copy-value", expected);
  });

  test("historial de búsquedas recientes: guarda, persiste y se limpia", async ({
    page,
  }) => {
    await page.goto("/buscador-usuarios", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#search-input")).toBeFocused(RESULT);
    await page.fill("#search-input", DNI);
    await page.waitForSelector("#results-grid > *", RESULT);

    // Al vaciar el buscador aparecen los chips de recientes.
    await page.fill("#search-input", "");
    const recent = page.locator("#recent-searches");
    const chip = recent.getByRole("button", { name: DNI, exact: true });
    await expect(chip).toBeVisible(RESULT);

    // Persiste tras recargar (localStorage).
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page
        .locator("#recent-searches")
        .getByRole("button", { name: DNI, exact: true }),
    ).toBeVisible(RESULT);

    // Click en el chip vuelve a buscar.
    await page
      .locator("#recent-searches")
      .getByRole("button", { name: DNI, exact: true })
      .click();
    await expect(page.locator("#search-input")).toHaveValue(DNI);
    await page.waitForSelector("#results-grid > *", RESULT);

    // Vaciar de nuevo y limpiar historial.
    await page.fill("#search-input", "");
    await page
      .locator("#recent-searches")
      .getByRole("button", { name: "Limpiar", exact: true })
      .click();
    await expect(
      page
        .locator("#recent-searches")
        .getByRole("button", { name: DNI, exact: true }),
    ).toHaveCount(0);
    await expect(page.locator("#recent-searches")).toBeHidden();
  });
});
