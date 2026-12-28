import { expect, test } from "@playwright/test";

const SMOKE_ROUTES = [
  { path: "/", name: "Showcase Twins" },
  { path: "/screen", name: "Red-Team Screener" },
  { path: "/radar", name: "Alt-Data Radar" },
  { path: "/evals", name: "Live Unit Economics & Evals" },
] as const;

for (const route of SMOKE_ROUTES) {
  test(`${route.name} (${route.path}) renders cleanly with zero runtime or 5xx errors`, async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });

    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    page.on("response", (response) => {
      if (response.status() >= 500) {
        serverErrors.push(`${response.status()} ${response.url()}`);
      }
    });

    const response = await page.goto(route.path, { waitUntil: "networkidle" });
    expect(response, `Expected HTTP response for ${route.path}`).not.toBeNull();
    expect(response?.status() ?? 500).toBeLessThan(400);

    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();

    expect(consoleErrors, `Console errors on ${route.path}`).toEqual([]);
    expect(pageErrors, `Uncaught page errors on ${route.path}`).toEqual([]);
    expect(serverErrors, `HTTP 5xx responses on ${route.path}`).toEqual([]);
  });
}
