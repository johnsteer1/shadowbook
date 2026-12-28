import { expect, test } from "@playwright/test";

test("screener preserves form, live SSE progress, and completed report across route navigation", async ({
  page,
}) => {
  const sampleReport = {
    deal_name: "Charlotte South End Transit Multifamily",
    asset_class: "Multifamily",
    market: "Charlotte, NC",
    submarket: "South End",
    verdict: "caution",
    conviction_score: 64,
    thesis_summary:
      "Elevated 2025-2026 Class-A apartment deliveries pressure near-term lease-up concessions.",
    red_flags: [
      {
        severity: "high",
        title: "2025-2026 South End supply wave",
        detail: "Public permit filings show 3,200+ competing Class-A units delivering nearby.",
        citation_url: "https://example.org/charlotte-permits",
      },
    ],
    proposed_hypotheses: [
      {
        title: "South End Class-A concessions remain under 6 weeks free",
        category: "supply",
        initial_prob: 0.62,
        breach_threshold: 0.4,
        direction: "below",
        rationale: "Public REIT earnings cite elevated Sunbelt lease-up concessions.",
      },
    ],
    suggested_monitors: [
      {
        name: "Mecklenburg Multifamily Permits",
        query: "Charlotte South End multifamily building permits",
        frequency: "1d",
      },
    ],
    public_citations: [
      {
        title: "City of Charlotte Public Permit Portal",
        url: "https://example.org/charlotte-permits",
        excerpt: "Multifamily starts elevated along the Lynx Blue Line corridor.",
      },
    ],
  };

  await page.route("**/api/screen", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    const sseBody = [
      `event: phase\ndata: ${JSON.stringify({ phase: "initializing", message: "Initializing..." })}\n\n`,
      `event: phase\ndata: ${JSON.stringify({ phase: "searching", message: "Searching public filings..." })}\n\n`,
      `event: citation\ndata: ${JSON.stringify(sampleReport.public_citations[0])}\n\n`,
      `event: report\ndata: ${JSON.stringify({ agent_run_id: "run-qa-1", report: sampleReport })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ agent_run_id: "run-qa-1", latency_ms: 1200, estimated_cost_usd: 0.012, input_tokens: 500, output_tokens: 200, status: "completed" })}\n\n`,
    ].join("");

    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
      body: sseBody,
    });
  });

  await page.goto("/screen", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sunbelt Multifamily" }).click();

  const promptBefore = await page.locator("textarea").first().inputValue();
  expect(promptBefore.length).toBeGreaterThan(20);

  // Start screen and immediately navigate to /radar while stream is in flight
  await page.getByRole("button", { name: /Run 60s Red-Team Screen/i }).click();
  await page.locator('header a[href="/radar"]').first().click();
  await page.waitForURL("**/radar");

  // Wait for the background stream to complete, then return to /screen
  await page.waitForTimeout(600);
  await page.locator('header a[href="/screen"]').first().click();
  await page.waitForURL("**/screen");

  // Form input AND completed report must be preserved
  await expect(page.locator("textarea").first()).toHaveValue(promptBefore);
  await expect(page.getByText("Charlotte South End Transit Multifamily")).toBeVisible();

  // Promote to Twin button should open pre-populated modal and close on Escape
  await page.getByRole("button", { name: /Promote to Twin/i }).click();
  await expect(page.locator("#promote-deal-name")).toHaveValue(
    "Charlotte South End Transit Multifamily",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator("#promote-deal-name")).toHaveCount(0);
});

test("access gate popover opens with dialog role and closes on Escape", async ({ page }) => {
  await page.goto("/", { waitUntil: "networkidle" });
  const unlockBtn = page.getByRole("button", { name: /Unlock Paid Triggers/i });
  if ((await unlockBtn.count()) > 0) {
    await unlockBtn.click();
    const dialog = page.getByRole("dialog", { name: /Operator Access Code/i });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});

test("mobile viewport has accessible navigation and zero horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  for (const route of ["/", "/screen", "/radar", "/evals"]) {
    await page.goto(route, { waitUntil: "networkidle" });

    // Mobile nav strip exposes all 4 primary routes
    const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.locator("a")).toHaveCount(4);

    // No horizontal page overflow
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      overflow.scrollWidth,
      `Horizontal overflow on mobile ${route}: ${overflow.scrollWidth} > ${overflow.clientWidth}`,
    ).toBeLessThanOrEqual(overflow.clientWidth + 1);
  }
});
