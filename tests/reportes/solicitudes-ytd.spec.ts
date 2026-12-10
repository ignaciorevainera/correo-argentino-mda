import "dotenv/config";
import fs from "node:fs";
import { test, expect } from "@playwright/test";
import { createTestUserAndSession, cleanupTestUser, setSessionCookie } from "../helpers/auth";

let adminUser: Awaited<ReturnType<typeof createTestUserAndSession>>;

test.beforeAll(async () => {
  adminUser = await createTestUserAndSession("admin", { helpdeskName: "TI_GSM_MDA TI" });
});

test.afterAll(async () => {
  if (adminUser) await cleanupTestUser(adminUser.userId, adminUser.sessionId);
});

test("Solicitudes YTD: tendencia por canal (6m cerrados), gráfico, tabla y Word", async ({
  context,
  page,
}) => {
  await setSessionCookie(context, adminUser.signedSessionId);
  const response = await page.goto("/reportes/solicitudes-ytd");
  expect(response?.status()).toBe(200);

  await expect(page.locator("h1")).toContainText("Solicitudes en lo que va del año");
  await expect(page.getByText(/meses? cerrados?/i).first()).toBeVisible();
  await expect(page.getByText(/en curso/i).first()).toBeVisible();

  const trendSection = page.locator('section[aria-label="Tendencia por canal últimos 6 meses"]');
  await expect(trendSection).toBeVisible();
  await expect(trendSection).toContainText("Tendencia (OLS)");

  const canvas = trendSection.locator("[data-chart-canvas]");
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.height).toBeGreaterThan(0);

  await expect(trendSection.locator("[data-export-png]")).toBeVisible();
  await expect(trendSection.locator("[data-export-csv]")).toBeVisible();

  await trendSection.locator("[data-table-toggle]").click();
  const chartTable = trendSection.locator("[data-chart-table]");
  await expect(chartTable).toBeVisible();
  await expect(chartTable).toContainText("Web");
  await expect(chartTable).not.toContainText("Otros canales");

  const summaryTable = trendSection.locator("table").last();
  await expect(summaryTable).toContainText("Web");
  await expect(summaryTable).toContainText("Teléfono");
  await expect(summaryTable).toContainText("Correo");
  await expect(summaryTable).not.toContainText("Otros canales");

  await page.getByRole("button", { name: /Exportar/i }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#btn-export-word-ytd").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.doc$/);

  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const docContent = fs.readFileSync(filePath!, "utf-8");
  expect(docContent).toContain("Tendencia por Canal");
});

test("Dashboard /reportes: widget Solicitudes del año muestra Meses cerrados", async ({
  context,
  page,
}) => {
  await setSessionCookie(context, adminUser.signedSessionId);
  const response = await page.goto("/reportes");
  expect(response?.status()).toBe(200);

  await expect(page.getByText("Solicitudes del año")).toBeVisible();
  await expect(page.getByText("Meses cerrados")).toBeVisible();
});
