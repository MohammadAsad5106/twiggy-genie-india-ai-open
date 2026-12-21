import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", console.error);
  await page.goto(process.env.EVAL_BASE_URL || "http://localhost:3000");
  await page.getByText("New here?", { exact: false }).click();
  for (const [name, value] of Object.entries({
    email: crypto.randomUUID() + "@example.org",
    password: crypto.randomUUID(),
    address: "Test landmark",
  }))
    await page.locator("[name=" + name + "]").fill(value);
  await page.getByRole("button", { name: /Create account/ }).click();
  const send = async (message) => {
    await page.getByLabel("Message Genie").fill(message);
    await page.getByRole("button", { name: /Send/ }).click();
  };
  await send("Add D0001");
  await page.getByText("Choose Review order", { exact: false }).waitFor();
  await page.getByText("Review order →").click();
  await page.getByRole("button", { name: "Yes" }).click();
  await page.getByText("Order placed for", { exact: false }).waitFor();
  await page.reload();
  await page.getByText("Cancel order", { exact: true }).click();
  await page
    .locator("aside")
    .getByText("CANCELLED · ₹343", { exact: true })
    .waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  console.log(
    "Browser signup, checkout, reload, cancellation and mobile width passed",
  );
} finally {
  await browser.close();
}
