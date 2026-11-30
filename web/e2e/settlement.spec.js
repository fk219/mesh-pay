import { expect, test } from "@playwright/test";

test("a full route settles once and the ledger reconciles", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: /money that moves/i })).toBeVisible();

  await page.getByRole("button", { name: /run the full route/i }).click();
  await expect(page.getByText("₹4,850")).toBeVisible();
  await expect(page.getByText("Balanced", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: /duplicate storm/i }).click();
  await expect(page.getByText(/1 settled · 3 duplicates dropped/i)).toBeVisible();
  await expect(page.getByText("Balanced", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: /^Ledger$/ }).click();
  await expect(page.getByRole("heading", { name: /ledger/i })).toBeVisible();
  await expect(page.getByText("alice@demo").first()).toBeVisible();
  await expect(page.getByText("SETTLED").first()).toBeVisible();

  expect(pageErrors).toEqual([]);
});
