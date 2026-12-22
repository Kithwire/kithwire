// Function declaration (not an arrow) so Biome emits no semicolon: playwright-cli
// run-code evaluates this file as `(<code>)(page)`.
async function webReview(page) {
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const results = [];
  // KITHWIRE_WEB_URL overrides the origin of the page already open in playwright-cli.
  const origin =
    (typeof process !== "undefined" && process.env.KITHWIRE_WEB_URL) ||
    (await page.evaluate(() => location.origin));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const mode of ["light", "dark", "large"]) {
    await page.setViewportSize({
      width: mode === "large" ? 320 : 390,
      height: 844,
    });
    await page.goto(`${origin}/visual-review`);
    if (mode === "dark")
      await page
        .getByRole("button", { name: "Dark mode", exact: true })
        .click();
    if (mode === "large")
      await page
        .getByRole("button", { name: "Large text", exact: true })
        .click();
    await page
      .getByRole("button", { name: "Retry preview", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "Open file: Trail.png", exact: true })
      .locator("img")
      .evaluate((img) => img.decode());
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    });
    check(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Horizontal overflow",
    );
    const prompts = await page
      .locator("textarea[placeholder]")
      .evaluateAll((inputs) =>
        inputs.map((input) => ({
          prompt: input.getAttribute("placeholder"),
          clipped:
            input.scrollHeight > input.clientHeight + 1 ||
            input.scrollWidth > input.clientWidth + 1,
        })),
      );
    check(prompts.length >= 2, "Expected both empty composers");
    check(
      prompts.every((input) => !input.clipped),
      "Clipped composer prompt",
    );
    await page.screenshot({
      path: `output/playwright/states/web-${mode}.png`,
      fullPage: true,
      animations: "disabled",
    });
    const log = page.getByRole("log", { name: "Messages" });
    await log.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    check(
      await log.evaluate((element) => {
        const style = getComputedStyle(element);
        return (
          element.matches(":focus-visible") &&
          style.outlineStyle === "solid" &&
          Number.parseFloat(style.outlineWidth) >= 2 &&
          Number.parseFloat(style.outlineOffset) < 0
        );
      }),
      "The message list needs a visible inset keyboard focus ring",
    );
    check(
      await log.evaluate(
        (element) =>
          !CSS.supports("overflow-anchor", "none") ||
          getComputedStyle(element).overflowAnchor === "none",
      ),
      "Native scroll anchoring would duplicate history compensation",
    );
    const book = page.getByRole("button", {
      name: "Book a table",
      exact: true,
    });
    await book.first().click();
    check(
      (await page.getByRole("button", { name: /Sending/ }).count()) > 0,
      "Pending state missing",
    );
    await page
      .getByRole("button", { name: /Sending/ })
      .waitFor({ state: "detached" });
    await book.first().click();
    await page
      .getByRole("alert")
      .filter({
        hasText:
          "That action didn't go through. Choose an action to try again.",
      })
      .waitFor();
    check((await book.count()) === 1, "Retry choice missing");
    await page
      .getByRole("button", { name: "Open file: Trail.png", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      check(
        await dialog.evaluate((el) => el.contains(document.activeElement)),
        "Dialog focus escaped",
      );
    }
    await page.keyboard.press("Escape");
    check((await dialog.count()) === 0, "Escape failed");
    results.push({
      mode,
      overflow: false,
      cardSuccess: true,
      cardRetry: true,
      focusTrap: true,
    });
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  check(
    await page.evaluate(() => {
      const cursor = document.createElement("span");
      cursor.className = "kithwire-stream-cursor";
      document.body.append(cursor);
      const stopped = getComputedStyle(cursor).animationName === "none";
      cursor.remove();
      return stopped;
    }),
    "Stream cursor still animates under reduced motion",
  );
  return results;
}
