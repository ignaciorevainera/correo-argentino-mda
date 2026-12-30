import "dotenv/config";
import { test, expect } from "@playwright/test";
import { db } from "../../src/db/index";
import {
  users,
  sessions,
  agents,
  weekendOvertimeShifts,
} from "../../src/db/schema";
import { eq } from "drizzle-orm";
import { createHmac } from "crypto";
import { setSessionCookie } from "../helpers/auth";

const SECRET_KEY =
  process.env.SESSION_SECRET || "fallback-secret-do-not-use-in-prod";

function signSessionId(sessionId: string): string {
  const signature = createHmac("sha256", SECRET_KEY)
    .update(sessionId)
    .digest("base64url");
  return `${sessionId}.${signature}`;
}

let adminUserId: number;
let adminSessionId: string;
let testAgentId: number;

test.beforeAll(async () => {
  const ts = Date.now();
  const username = `overtime_preview_admin_${ts}`;
  adminSessionId = `overtime_preview_session_${ts}`;

  const [{ id }] = await db
    .insert(users)
    .values({
      username,
      password: "hashed_fake_password",
      role: "admin",
    })
    .returning({ id: users.id });
  adminUserId = id;

  await db.insert(sessions).values({
    id: adminSessionId,
    userId: adminUserId,
    expiresAt: Date.now() + 1000 * 60 * 60 * 24,
  });

  const [{ id: agentId }] = await db
    .insert(agents)
    .values({
      name: `HE Test 2027 ${ts}`,
      username: `he_test_2027_${ts}`,
      enCronograma: true,
      horarioDefault: "09:00 - 18:00",
      location: "Monte Grande",
    })
    .returning({ id: agents.id });
  testAgentId = agentId;
});

test.afterAll(async () => {
  if (testAgentId !== undefined) {
    try {
      await db
        .delete(weekendOvertimeShifts)
        .where(eq(weekendOvertimeShifts.agentId, testAgentId));
    } finally {
      await db.delete(agents).where(eq(agents.id, testAgentId));
    }
  }
  if (adminSessionId) {
    await db.delete(sessions).where(eq(sessions.id, adminSessionId));
  }
  if (adminUserId !== undefined) {
    await db.delete(users).where(eq(users.id, adminUserId));
  }
});

test.describe("Overtime preview modal", () => {
  test("Ver Mes button opens modal with month header", async ({
    context,
    page,
  }) => {
    const signedId = signSessionId(adminSessionId);
    await setSessionCookie(context, signedId);

    await page.goto("/supervision/cronograma");
    await page.waitForTimeout(500);

    // Switch to overtime tab
    await page.click("#switch-to-overtime-btn");
    await page.waitForTimeout(300);

    // Click "Ver Mes" button
    await page.click("#preview-month-btn");

    // Modal should appear
    const modal = page.locator("#overtime-preview-modal");
    await expect(modal).toBeVisible();

    // Modal should have a month selector with options
    const header = modal.locator("#preview-month");
    await expect(header).toBeVisible();

    // Modal should have a content container
    const content = modal.locator("#overtime-preview-content");
    await expect(content).toBeVisible();

    // Modal should have prev/next month buttons
    await expect(modal.locator("#preview-month-prev")).toBeVisible();
    await expect(modal.locator("#preview-month-next")).toBeVisible();

    // Close via close button
    await modal.locator("#preview-close-btn").click();
    await expect(modal).not.toBeVisible();
  });

  test("Modal can be opened, navigated, and closed via backdrop", async ({
    context,
    page,
  }) => {
    const signedId = signSessionId(adminSessionId);
    await setSessionCookie(context, signedId);

    await page.goto("/supervision/cronograma");
    await page.waitForTimeout(500);
    await page.click("#switch-to-overtime-btn");
    await page.waitForTimeout(300);
    await page.click("#preview-month-btn");

    const modal = page.locator("#overtime-preview-modal");
    await expect(modal).toBeVisible();

    // Navigate to previous month
    await modal.locator("#preview-month-prev").click();
    await page.waitForTimeout(300);

    // Modal should still be visible after navigation
    await expect(modal).toBeVisible();

    // Navigate to next month (back to original)
    await modal.locator("#preview-month-next").click();
    await page.waitForTimeout(300);
    await expect(modal).toBeVisible();

    // Close via backdrop click (press Escape)
    await page.keyboard.press("Escape");
    await expect(modal).not.toBeVisible();
  });

  test("Permite seleccionar enero 2027 (2 y 3) y asignar horas extras", async ({
    context,
    page,
  }) => {
    const signedId = signSessionId(adminSessionId);
    await setSessionCookie(context, signedId);

    await page.goto("/supervision/cronograma");
    await expect(page.locator("#monthly-view-skeleton")).toHaveCount(0);
    await page.click("#switch-to-overtime-btn");
    await page.click("#preview-month-btn");

    const modal = page.locator("#overtime-preview-modal");
    const monthSelect = modal.locator("#preview-month");
    await expect(modal).toBeVisible();
    await expect(monthSelect).toBeVisible();

    await monthSelect.selectOption("2026-12");
    await expect(monthSelect).toHaveValue("2026-12");
    await expect(
      monthSelect.locator('option[value="2027-01"]'),
    ).toHaveText("Enero 2027");

    // Vía 1: botón Mes siguiente desde 2026-12 -> 2027-01
    await modal.locator("#preview-month-next").click();
    await expect(monthSelect).toHaveValue("2027-01");
    await expect(modal.locator("#overtime-card-2027-01-02")).toContainText(
      "Sáb 2 y Dom 3 Ene",
    );

    // Vía 2: volver a 2026-12 y elegir 2027-01 desde el <select>
    await monthSelect.selectOption("2026-12");
    await expect(monthSelect).toHaveValue("2026-12");
    await monthSelect.selectOption("2027-01");
    await expect(monthSelect).toHaveValue("2027-01");
    const weekendCard = modal.locator("#overtime-card-2027-01-02");
    await expect(weekendCard).toBeVisible();

    // Seleccionar el fin de semana del 2 y 3 de enero 2027
    await weekendCard.click();
    await expect(modal).not.toBeVisible();
    await expect(page.locator("#overtime-weekend-date-display")).toHaveText(
      "02/01/27",
    );

    // Asignar turno sábado 09:00-13:00
    await page.locator("#overtime-shift-agent").selectOption(String(testAgentId));
    await page.locator("#overtime-shift-day").selectOption("saturday");
    await page.locator("#overtime-shift-start").fill("09:00");
    await page.locator("#overtime-shift-end").fill("13:00");
    await page.locator("#overtime-shift-submit-btn").click();

    await expect(page.locator("#overtime-shifts-list")).toContainText(
      "09:00–13:00",
    );
    await expect(
      page.locator(
        `#overtime-timeline-body .overtime-timeline-bar[data-agent-id="${testAgentId}"]`,
      ),
    ).toHaveCount(1);

    // Asignar turno domingo 10:00-14:00
    await page.locator("#overtime-shift-agent").selectOption(String(testAgentId));
    await page.locator("#overtime-shift-day").selectOption("sunday");
    await page.locator("#overtime-shift-start").fill("10:00");
    await page.locator("#overtime-shift-end").fill("14:00");
    await page.locator("#overtime-shift-submit-btn").click();

    await expect(page.locator("#overtime-shifts-list")).toContainText(
      "09:00–13:00",
    );
    await expect(page.locator("#overtime-shifts-list")).toContainText(
      "10:00–14:00",
    );
    await expect(
      page.locator(
        `#overtime-timeline-body .overtime-timeline-bar[data-agent-id="${testAgentId}"]`,
      ),
    ).toHaveCount(2);

    // Reabrir vista previa y verificar resumen acumulado (8 hs, 1 operador)
    await page.click("#preview-month-btn");
    await expect(modal).toBeVisible();
    await expect(monthSelect).toHaveValue("2027-01");
    await expect(weekendCard).toContainText("8");
    await expect(weekendCard).toContainText("1 operador");
  });
});
