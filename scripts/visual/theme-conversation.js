// Function declaration (not an arrow) so Biome emits no semicolon: playwright-cli
// run-code evaluates this file as `(<code>)(page)`.
async function themeConversation(page) {
  const results = [];
  // KITHWIRE_WEB_URL overrides the origin of the page already open in playwright-cli.
  const origin =
    (typeof process !== "undefined" && process.env.KITHWIRE_WEB_URL) ||
    (await page.evaluate(() => location.origin));
  // Values from docs/design/theme-palettes.json (run-code cannot import it).
  const expected = {
    light: { fill: "#6955e5", controlBorder: "rgb(119, 119, 134)" },
    dark: { fill: "#a595ff", controlBorder: "rgb(143, 142, 159)" },
  };
  const appearanceLabels = {
    system: "Auto",
    light: "Light",
    dark: "Dark",
  };
  async function selectAppearance(appearance) {
    const group = page.getByRole("radiogroup", { name: "Appearance" });
    await group.waitFor({ state: "visible" });
    const radio = group.getByRole("radio", {
      name: appearanceLabels[appearance],
      exact: true,
    });
    await radio.click();
    if ((await radio.getAttribute("aria-checked")) !== "true")
      throw new Error(`Appearance radio ${appearance} was not checked`);
    const root = page.getByTestId("kithwire-chat-root");
    if ((await root.getAttribute("data-kithwire-appearance")) !== appearance)
      throw new Error(`Appearance attribute did not update to ${appearance}`);
  }
  for (const appearance of ["light", "dark"]) {
    // The OS asks for the other appearance; the sample's explicit choice wins.
    await page.emulateMedia({
      colorScheme: appearance === "dark" ? "light" : "dark",
      reducedMotion: "reduce",
    });
    await page.setViewportSize({ width: 1160, height: 1000 });
    await page.goto(origin);
    const signIn = page.getByRole("button", {
      name: "Sign in as Bob",
      exact: true,
    });
    if (await signIn.count()) await signIn.click();
    await selectAppearance(appearance);
    await page.getByRole("link", { name: /^Friday plans/ }).click();
    // The sidebar preview can also show the last message.
    const lastMessage = page
      .getByRole("main")
      .getByText("Agreed. See you Friday!", { exact: true });
    await lastMessage.waitFor();
    const root = page.getByTestId("kithwire-chat-root");
    if ((await root.getAttribute("data-kithwire-appearance")) !== appearance)
      throw new Error("Appearance lost during navigation");
    const colors = await root.evaluate((el) => ({
      fill: getComputedStyle(el)
        .getPropertyValue("--color-kithwire-bubble-outgoing")
        .trim()
        .toLowerCase(),
      controlBorder: getComputedStyle(
        document.querySelector(".kithwire-composer-input"),
      ).borderTopColor,
    }));
    if (
      colors.fill !== expected[appearance].fill ||
      colors.controlBorder !== expected[appearance].controlBorder
    )
      throw new Error("Wrong conversation palette: " + JSON.stringify(colors));
    const foregrounds = await page.evaluate(() =>
      [".chat-header h2", ".chat-back", ".sidebar-header"].map(
        (selector) => getComputedStyle(document.querySelector(selector)).color,
      ),
    );
    const expectedForeground =
      appearance === "dark" ? "rgb(246, 245, 251)" : "rgb(24, 24, 29)";
    if (foregrounds.some((color) => color !== expectedForeground))
      throw new Error(
        "Sample foreground does not match appearance: " +
          JSON.stringify(foregrounds),
      );
    for (const viewport of [
      { width: 320, height: 844 },
      { width: 390, height: 844 },
      { width: 1160, height: 1000 },
    ]) {
      await page.setViewportSize(viewport);
      await lastMessage.scrollIntoViewIfNeeded();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      });
      const geometry = await page.evaluate(() => {
        const input = document.querySelector(".kithwire-composer-input");
        const send = document.querySelector(".kithwire-composer-send");
        const action = document.querySelector(".kithwire-cards-action-card-5");
        return {
          page: document.documentElement.scrollWidth,
          viewport: innerWidth,
          composerRadius: getComputedStyle(input).borderRadius,
          inputSize: getComputedStyle(input).fontSize,
          sendWidth: send.getBoundingClientRect().width,
          sendHeight: send.getBoundingClientRect().height,
          actionWeight: getComputedStyle(action).fontWeight,
          actionRadius: getComputedStyle(action).borderRadius,
          actionShadow: getComputedStyle(action).boxShadow,
          roundedBubbles: [
            ...document.querySelectorAll(".message-bubble:not(.rich-content)"),
          ].every(
            (el) =>
              getComputedStyle(el).borderRadius === "24px" &&
              getComputedStyle(el).boxShadow === "none",
          ),
        };
      });
      if (geometry.page > geometry.viewport)
        throw new Error("Conversation overflow");
      if (
        geometry.composerRadius !== "24px" ||
        geometry.inputSize !== "16px" ||
        geometry.sendWidth !== 48 ||
        geometry.sendHeight !== 48 ||
        !geometry.roundedBubbles ||
        geometry.actionRadius !== "24px" ||
        geometry.actionShadow !== "none" ||
        geometry.actionWeight !== "600"
      )
        throw new Error(
          "Sample composer/card drift: " + JSON.stringify(geometry),
        );
      const path =
        viewport.width === 390
          ? `output/playwright/theme/web-${appearance}-conversation.png`
          : `output/playwright/web-${appearance}-${viewport.width}.png`;
      await page.screenshot({ path, animations: "disabled" });
    }
    results.push({ appearance, overflow: false });
  }
  // "System" follows the OS appearance.
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1160, height: 1000 });
  await page.locator(".sidebar").waitFor({ state: "visible" });
  await selectAppearance("system");
  const system = await page
    .getByTestId("kithwire-chat-root")
    .evaluate((el) =>
      getComputedStyle(el)
        .getPropertyValue("--color-kithwire-bubble-outgoing")
        .trim()
        .toLowerCase(),
    );
  if (system !== expected.dark.fill)
    throw new Error("System appearance ignores the OS: " + system);
  results.push({ appearance: "system", follows: "dark" });
  return results;
}
