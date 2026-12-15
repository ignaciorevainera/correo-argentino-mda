import { test, expect } from "@playwright/test";
import {
  cleanupTestUser,
  createTestUserAndSession,
  setSessionCookie,
  type TestUser,
} from "../helpers/auth";

test.describe("command palette · RBAC (#253)", () => {
  let agent: TestUser;

  test.beforeAll(async () => {
    agent = await createTestUserAndSession("agent", {
      helpdeskName: "TI_GSM_MDA TI",
    });
  });

  test.afterAll(async () => {
    await cleanupTestUser(agent.userId, agent.sessionId);
  });

  test("un agent no ve Oficinas → Estadísticas", async ({ context, page }) => {
    await setSessionCookie(context, agent.signedSessionId);
    await page.goto("/");

    await page.locator("[data-open-command-palette]").first().click();
    const palette = page.locator("#command-palette");
    await expect(palette).toBeVisible();

    await expect(
      palette.locator('a[href*="/oficinas/estadisticas"]'),
    ).toHaveCount(0);
  });
});
