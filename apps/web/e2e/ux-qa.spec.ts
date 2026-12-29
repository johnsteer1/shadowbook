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
  const newScreenBtn = page.getByRole("button", { name: /New Screen/i });
  if ((await newScreenBtn.count()) > 0) {
    await newScreenBtn.click();
  }
  await page.getByRole("button", { name: "Industrial Lease-Up · Terreno" }).click();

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

test("selecting a recent screen syncs ?run= URL param and survives full page reload", async ({
  page,
}) => {
  await page.goto("/screen", { waitUntil: "networkidle" });
  const recentButtons = page.locator("button[aria-pressed]");
  const count = await recentButtons.count();
  test.skip(count < 2, "Requires at least 2 seeded recent public screens");

  // Auto-selected first run should already populate ?run=
  expect(page.url()).toContain("?run=");

  // Click second recent screen and verify URL updates immediately
  const secondTitle = (await recentButtons.nth(1).locator("p").first().textContent())?.trim() ?? "";
  expect(secondTitle.length).toBeGreaterThan(3);
  await recentButtons.nth(1).click();
  await expect(recentButtons.nth(1)).toHaveAttribute("aria-pressed", "true");
  const urlAfterClick = page.url();
  expect(urlAfterClick).toContain("?run=");

  // Full page reload must preserve the exact selected run
  await page.reload({ waitUntil: "networkidle" });
  expect(page.url()).toBe(urlAfterClick);
  await expect(recentButtons.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: secondTitle })).toBeVisible();
});

test("mobile viewport has accessible navigation and zero horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  for (const route of ["/", "/screen", "/radar", "/evals", "/guide"]) {
    await page.goto(route, { waitUntil: "networkidle" });

    // Mobile nav strip exposes all 5 primary routes
    const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.locator("a")).toHaveCount(5);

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

test("screener composer defaults to compact bar when recent runs exist and toggles cleanly", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/screen", { waitUntil: "networkidle" });
  const recentCount = await page.locator("button[aria-pressed]").count();
  test.skip(recentCount < 1, "Requires at least 1 seeded recent public screen");

  // Collapsed by default when an archived run is loaded
  await expect(page.locator("#deal-prompt")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /New Screen/i })).toBeVisible();

  // Clicking New Screen expands the horizontal composer
  await page.getByRole("button", { name: /New Screen/i }).click();
  await expect(page.locator("#deal-prompt")).toBeVisible();

  // Clicking Hide Form collapses it back
  await page.getByRole("button", { name: /Hide Form|Collapse/i }).click();
  await expect(page.locator("#deal-prompt")).toHaveCount(0);
});

test("URL-backed filter state persists across reload on /, /radar, and /evals", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  // Home gallery sort state
  await page.goto("/", { waitUntil: "networkidle" });
  const recentlyUpdatedBtn = page.getByRole("button", { name: /Recently Updated/i });
  if ((await recentlyUpdatedBtn.count()) > 0) {
    await recentlyUpdatedBtn.click();
    expect(page.url()).toContain("sort=updated");
    await page.reload({ waitUntil: "networkidle" });
    await expect(recentlyUpdatedBtn).toHaveAttribute("aria-pressed", "true");
  }

  // Radar lookback state
  await page.goto("/radar", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "180D" }).click();
  expect(page.url()).toContain("days=180");
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "180D" })).toHaveAttribute("aria-pressed", "true");

  // Evals lookback state
  await page.goto("/evals", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "90D" }).click();
  expect(page.url()).toContain("days=90");
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "90D" })).toHaveAttribute("aria-pressed", "true");
});

test("tablet, laptop, desktop, and ultrawide viewports render without horizontal overflow", async ({
  page,
}) => {
  const viewports = [
    { name: "ipad-portrait", width: 768, height: 1024 },
    { name: "ipad-landscape", width: 1024, height: 768 },
    { name: "laptop-1280", width: 1280, height: 800 },
    { name: "desktop-1920", width: 1920, height: 1080 },
    { name: "ultrawide-2560", width: 2560, height: 1080 },
  ];

  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const route of ["/", "/screen", "/radar", "/evals", "/guide"]) {
      await page.goto(route, { waitUntil: "networkidle" });
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal overflow on ${vp.name} ${route}: ${overflow.scrollWidth} > ${overflow.clientWidth}`,
      ).toBeLessThanOrEqual(overflow.clientWidth + 1);
    }
  }
});
