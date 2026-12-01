import { test, expect } from "@playwright/test";
import {
  cleanupTestUser,
  createTestUserAndSession,
  setSessionCookie,
  type TestUser,
} from "./helpers/auth";

test.describe("tema claro/oscuro/sistema (#191)", () => {
  let user: TestUser;

  test.beforeAll(async () => {
    user = await createTestUserAndSession("agent", {
      helpdeskName: "TI_GSM_MDA TI",
    });
  });

  test.afterAll(async () => {
    await cleanupTestUser(user.userId, user.sessionId);
  });

  test("sistema sigue prefers-color-scheme y permite elegir manualmente", async ({
    context,
    page,
  }) => {
    await setSessionCookie(context, user.signedSessionId);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => {
      localStorage.setItem("theme", "system");
    });

    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.getByRole("button", { name: "Elegir tema" }).click();
    await page.getByRole("button", { name: "Claro", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe(
      "light",
    );
    await page.getByRole("button", { name: "Elegir tema" }).click();
    const activeLightBg = await page
      .locator('[data-theme-option="light"]')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.locator('[data-theme-option="dark"]').hover();
    await page.waitForTimeout(300);
    const hoverLightBg = await page
      .locator('[data-theme-option="dark"]')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(activeLightBg).toBe(hoverLightBg);

    await page.getByRole("button", { name: "Oscuro", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.getByRole("button", { name: "Elegir tema" }).click();
    await page.getByRole("button", { name: "Sistema", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe(
      "system",
    );

    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });
});
