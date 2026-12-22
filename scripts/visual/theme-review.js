// Function declaration (not an arrow) so Biome emits no semicolon: playwright-cli
// run-code evaluates this file as `(<code>)(page)`.
async function themeReview(page) {
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const results = [];
  // KITHWIRE_WEB_URL overrides the origin of the page already open in playwright-cli.
  const origin =
    (typeof process !== "undefined" && process.env.KITHWIRE_WEB_URL) ||
    (await page.evaluate(() => location.origin));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Values from docs/design/theme-palettes.json (run-code cannot import it).
  const palettes = {
    light: {
      canvas: "rgb(255, 255, 255)",
      action: "rgb(24, 24, 29)",
      onAction: "rgb(255, 255, 255)",
      incoming: "rgb(241, 241, 242)",
      muted: "rgb(89, 89, 105)",
      controlBorder: "rgb(119, 119, 134)",
      focus: "rgb(100, 70, 204)",
    },
    dark: {
      canvas: "rgb(27, 27, 34)",
      action: "rgb(246, 245, 251)",
      onAction: "rgb(27, 27, 34)",
      incoming: "rgb(40, 40, 47)",
      muted: "rgb(180, 179, 195)",
      controlBorder: "rgb(143, 142, 159)",
      focus: "rgb(180, 165, 255)",
    },
  };
  for (const appearance of ["light", "dark", "large"]) {
    const palette = palettes[appearance === "dark" ? "dark" : "light"];
    await page.setViewportSize({
      width: appearance === "large" ? 320 : 390,
      height: 844,
    });
    await page.goto(`${origin}/visual-review`);
    if (appearance === "dark")
      await page
        .getByRole("button", { name: "Dark mode", exact: true })
        .click();
    if (appearance === "large")
      await page
        .getByRole("button", { name: "Large text", exact: true })
        .click();
    await page
      .getByRole("button", { name: "Retry preview", exact: true })
      .first()
      .waitFor();
    const attachment = page.getByRole("button", {
      name: "Open file: Trail.png",
      exact: true,
    });
    await attachment.locator("img").evaluate((img) => img.decode());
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
    await page.screenshot({
      path: `output/playwright/theme/web-${appearance}.png`,
      fullPage: true,
      animations: "disabled",
    });
    const book = page.getByRole("button", {
      name: "Book a table",
      exact: true,
    });
    // Catch host resets overriding SDK typography and responsive layout drift.
    const geometry = await book.first().evaluate((el) => {
      const card = el.closest('[data-testid="actioncard"]');
      const [first, second] = card.querySelectorAll("button");
      const body = card.querySelector(".kithwire-cards-action-card-3");
      const a = first.getBoundingClientRect(),
        b = second.getBoundingClientRect();
      return {
        weight: getComputedStyle(first).fontWeight,
        cardShadow: getComputedStyle(card).boxShadow,
        radius: getComputedStyle(first).borderRadius,
        font: getComputedStyle(first).fontFamily,
        bodySize: getComputedStyle(body).fontSize,
        height: parseFloat(getComputedStyle(first).minHeight),
        stacked: b.top >= a.bottom,
        fullWidth:
          Math.abs(
            a.width - first.parentElement.getBoundingClientRect().width,
          ) < 1,
      };
    });
    check(
      geometry.weight === "600" && geometry.font.includes("system-ui"),
      "Action typography overridden",
    );
    check(
      geometry.cardShadow === "none" &&
        geometry.radius === "24px" &&
        geometry.bodySize === "16px" &&
        geometry.height >= 48 &&
        geometry.stacked &&
        geometry.fullWidth,
      "Card geometry drift",
    );
    const input = page.getByTestId("input-field").first();
    const composer = await input.evaluate((el) => ({
      radius: getComputedStyle(el).borderRadius,
      fill: getComputedStyle(el).backgroundColor,
    }));
    check(composer.radius === "24px", "SDK composer shape drift");
    check(composer.fill === palette.canvas, "SDK composer fill drift");
    await input.focus();
    check(
      await input.evaluate(
        (el) => getComputedStyle(el).outlineStyle === "solid",
      ),
      "Composer focus not visible",
    );
    await input.fill("First line\nSecond line");
    check(
      await input.evaluate((el) => el.getBoundingClientRect().height > 48),
      "Composer does not grow",
    );
    await input.fill("");
    const colors = await book.first().evaluate((el) => ({
      fill: getComputedStyle(el).backgroundColor,
      text: getComputedStyle(el).color,
    }));
    check(
      colors.fill === palette.action && colors.text === palette.onAction,
      `Incorrect ${appearance} action colors: ${JSON.stringify(colors)}`,
    );
    // Every action, pending or waiting, stays opaque: muted on the incoming fill.
    await book.first().click();
    const pending = page.getByRole("button", { name: /Sending/ });
    check((await pending.count()) > 0, "Pending state missing");
    const waiting = await pending.first().evaluate((el) =>
      [...el.parentElement.querySelectorAll("button")].map((button) => {
        const style = getComputedStyle(button);
        return {
          busy: button.getAttribute("aria-busy"),
          opacity: style.opacity,
          fill: style.backgroundColor,
          text: style.color,
          border: style.borderTopColor,
        };
      }),
    );
    check(
      waiting[0].busy === "true" &&
        waiting.every(
          (b) =>
            b.opacity === "1" &&
            b.fill === palette.incoming &&
            b.text === palette.muted &&
            b.border === palette.controlBorder,
        ),
      `Pending actions not opaque and bounded: ${JSON.stringify(waiting)}`,
    );
    await pending.waitFor({ state: "detached" });
    await book.first().click();
    await page
      .getByText(
        "That action didn't go through. Choose an action to try again.",
        { exact: true },
      )
      .waitFor();
    check((await book.count()) === 1, "Retry choice missing");
    await attachment.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    // Keyboard focus on every dialog control draws the focus ring.
    const rings = [];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      check(
        await dialog.evaluate((el) => el.contains(document.activeElement)),
        "Dialog focus escaped",
      );
      rings.push(
        await page.evaluate(() => {
          const el = document.activeElement;
          const style = getComputedStyle(el);
          return {
            control: el.tagName === "BUTTON" || el.tagName === "A",
            ring: style.outlineStyle === "solid" ? style.outlineColor : null,
          };
        }),
      );
    }
    check(
      rings.filter((r) => r.control).every((r) => r.ring === palette.focus),
      `Dialog control without focus ring: ${JSON.stringify(rings)}`,
    );
    await page.keyboard.press("Escape");
    check((await dialog.count()) === 0, "Escape failed");
    results.push({
      appearance,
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
