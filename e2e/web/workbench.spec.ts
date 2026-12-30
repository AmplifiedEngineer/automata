import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { backlogTicket, detailFor, overviewWith, queuedTicket } from "./fixtures";

const ticketCard = (page: Page, key: string) =>
  page.getByRole("button", { name: new RegExp(`^${key}\\s`) });

test("search keeps summary counts and offers a clear filter", async ({ page }) => {
  const overview = overviewWith([backlogTicket(), queuedTicket()]);
  await page.route("**/api/overview", (route) => route.fulfill({ json: overview }));
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Workbench" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Backlog: 1" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Filter tickets" }).fill("no-match");
  await expect(page.getByRole("heading", { name: "No matching tickets" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Backlog: 1" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(ticketCard(page, "DEMO-1")).toBeVisible();
  await expect(page.locator('[aria-label="Backlog"]')).toBeVisible();
  for (const width of [320, 375, 720, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width < 768 ? 812 : 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `page should not overflow horizontally at ${width}px`,
    ).toBe(true);
  }
  await page.evaluate(() => localStorage.setItem("ae-theme", "dark"));
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  for (const width of [320, 375, 720, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width < 768 ? 812 : 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `dark theme should not overflow horizontally at ${width}px`,
    ).toBe(true);
  }
});

test("ticket actions report pending state and send the selected control", async ({ page }) => {
  await page.route("**/api/overview", (route) =>
    route.fulfill({ json: overviewWith([backlogTicket(), queuedTicket()]) }),
  );
  let requestBody: unknown;
  await page.route("**/api/tickets/DEMO-2/control", async (route) => {
    requestBody = route.request().postDataJSON();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({ status: 200, json: {} });
  });
  await page.goto("/");

  await page.getByRole("button", { name: "More actions for DEMO-2" }).click();
  await page.getByRole("menuitem", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Workstream action pending" })).toBeDisabled();
  await expect(page.getByText("DEMO-2 · Pause recorded")).toBeVisible();
  expect(requestBody).toEqual({ kind: "pause", token: expect.any(String) });
});

test("configuration save ignores duplicate form submissions while pending", async ({ page }) => {
  await page.route("**/api/overview", (route) => route.fulfill({ json: overviewWith([]) }));
  await page.route("**/api/configuration/statuses**", (route) =>
    route.fulfill({ json: { statuses: ["Todo"] } }),
  );
  let saveCount = 0;
  await page.route("**/api/configuration", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: {
          status: "Todo",
          githubHost: "github.com",
          projectKey: "DEMO",
          repo: "owner/project",
          base: "main",
          image: "node:latest",
          checkCommand: "npm test",
          agentImage: "agent:latest",
          agentContainerMemory: "2g",
          agentContainerCpus: "1",
          maxParallelWorkstreams: "1",
          maxConcurrentChecks: "1",
          tenant: "default",
          registryUrl: "file:./configuration.db",
          stateDir: "~/.local/state/automata",
          dashboardPort: "3000",
        },
      });
    saveCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return route.fulfill({ json: {} });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open configuration" }).click();
  await expect(page.getByRole("heading", { name: "Configuration" })).toBeVisible();
  const form = page.locator("form");
  await page.getByRole("button", { name: "Save configuration" }).click();
  await form.evaluate((element) => {
    if (!(element instanceof HTMLFormElement)) throw Error("Configuration form was not rendered");
    element.requestSubmit();
  });
  await expect.poll(() => saveCount).toBe(1);
  await expect(page.getByText(/Configuration saved/)).toBeVisible();
});

test("the ticket panel stays open when polling moves the ticket out of the board", async ({
  page,
}) => {
  const ticket = backlogTicket();
  let removed = false;
  await page.route("**/api/overview", (route) =>
    route.fulfill({ json: overviewWith(removed ? [] : [ticket]) }),
  );
  await page.route("**/api/tickets/DEMO-1", (route) => route.fulfill({ json: detailFor(ticket) }));
  await page.goto("/");
  await ticketCard(page, "DEMO-1").click();
  const dialog = page.getByRole("dialog", { name: "Ticket details: DEMO-1" });
  await expect(dialog).toBeVisible();
  removed = true;
  await expect(ticketCard(page, "DEMO-1")).toHaveCount(0, { timeout: 3000 });
  await expect(dialog).toBeVisible();
  await page.getByRole("button", { name: "Close ticket details" }).click();
  await expect(page.locator("#ticket-flow-heading")).toBeFocused();
});

test("menus and ticket dialog support keyboard focus and reduced motion", async ({ page }) => {
  const ticket = backlogTicket();
  await page.route("**/api/overview", (route) =>
    route.fulfill({ json: overviewWith([ticket, queuedTicket()]) }),
  );
  await page.route("**/api/tickets/DEMO-1", (route) => route.fulfill({ json: detailFor(ticket) }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");

  const menuTrigger = page.getByRole("button", { name: "More actions for DEMO-2" });
  await menuTrigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Actions for DEMO-2" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Pause" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menuTrigger).toBeFocused();

  const opener = ticketCard(page, "DEMO-1");
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Ticket details: DEMO-1" });
  await expect(dialog).toBeVisible();
  const panel = dialog;
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).transitionProperty))
    .toBe("none");
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("tabs name a real panel and cards are named by their visible text", async ({ page }) => {
  const ticket = backlogTicket();
  await page.route("**/api/overview", (route) => route.fulfill({ json: overviewWith([ticket]) }));
  await page.route("**/api/tickets/DEMO-1", (route) => route.fulfill({ json: detailFor(ticket) }));
  await page.goto("/");
  const panelOfSelectedTab = (list: Locator) =>
    list.getByRole("tab", { selected: true }).evaluate((tab) => {
      const id = tab.getAttribute("aria-controls") ?? "";
      return document.getElementById(id)?.getAttribute("role");
    });

  await expect(page.getByRole("tab", { name: "All", exact: true })).toBeVisible();
  expect(await panelOfSelectedTab(page.locator("body"))).toBe("tabpanel");

  const card = ticketCard(page, "DEMO-1");
  await expect(card).toHaveAccessibleName(
    /Make the dashboard easier to scan.*Current step: Queued/,
  );
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Ticket details: DEMO-1" });
  for (const name of ["Activity", "Conversation", "Agent output"]) {
    await dialog.getByRole("tab", { name }).click();
    expect(await panelOfSelectedTab(dialog), `${name} should control a panel`).toBe("tabpanel");
  }
});
