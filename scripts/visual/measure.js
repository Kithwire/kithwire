// Evaluate this expression in the current browser page after fonts and layout settle.
// Flags are leads for review. For example, an intentional ellipsis can be valid.
{
  const root = document.documentElement;
  const rect = (element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [x, y, width, height].map((value) => Math.round(value * 10) / 10);
  };
  const label = (element) =>
    (
      element.getAttribute("aria-label") ||
      element.getAttribute("title") ||
      element.getAttribute("placeholder") ||
      element.innerText ||
      element.tagName
    )
      .trim()
      .slice(0, 68);
  const shown = (element) =>
    element.getClientRects().length &&
    getComputedStyle(element).visibility !== "hidden";
  function visibleControls() {
    const controls = Array.from(
      document.querySelectorAll(
        "button, a[href], input:not([type=hidden]), textarea, select, [role=button], [role=tab], [contenteditable=true]",
      ),
    ).filter(shown);
    const visible = controls.filter((element) => {
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return top < innerHeight && bottom > 0 && left < innerWidth && right > 0;
    });
    return visible;
  }
  function recordWidths(e, style, clipping, scrolling) {
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 1) {
      const item = [
        label(e),
        rect(e),
        e.scrollWidth,
        style.overflowX,
        style.textOverflow,
      ];
      if (["auto", "scroll"].includes(style.overflowX)) scrolling.push(item);
      if (["clip", "hidden"].includes(style.overflowX)) clipping.push(item);
    }
  }
  function inspectLayout() {
    const clipping = [];
    const scrolling = [];
    const outer = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_ELEMENT,
    );
    while (walker.nextNode()) {
      const e = walker.currentNode;
      if (!(e instanceof HTMLElement) || !e.clientWidth || !shown(e)) continue;
      const style = getComputedStyle(e);
      recordWidths(e, style, clipping, scrolling);
      if (
        root.scrollWidth > innerWidth + 1 &&
        e.getBoundingClientRect().right > innerWidth + 1 &&
        outer.length < 12
      )
        outer.push([label(e), rect(e)]);
    }
    return { clipping, scrolling, outer };
  }
  function pageDetails() {
    return {
      path: location.pathname,
      title: document.title,
      locale: navigator.language,
      engine: navigator.userAgent,
      deviceScale: devicePixelRatio,
      width: innerWidth,
      height: innerHeight,
      scrollY,
      textSize: getComputedStyle(root).fontSize,
      bodySize: getComputedStyle(document.body).fontSize,
      prefersDark: matchMedia("(prefers-color-scheme: dark)").matches,
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      theme:
        root.dataset.theme ||
        root.style.colorScheme ||
        document.querySelector("[data-kithwire-appearance]")?.dataset
          .kithwireAppearance,
    };
  }
  function measurements() {
    const { clipping, scrolling, outer } = inspectLayout();
    const focus = document.activeElement;
    const visible = visibleControls();
    return {
      ...pageDetails(),
      overflow: Math.max(0, root.scrollWidth - innerWidth),
      outer,
      clipping: clipping.slice(0, 14),
      scrolling: scrolling.slice(0, 12),
      headings: Array.from(document.querySelectorAll("h1,h2"))
        .filter(shown)
        .slice(0, 10)
        .map(label),
      focus:
        focus && focus !== document.body
          ? [label(focus), rect(focus), focus.matches(":focus-visible")]
          : null,
      controls: visible.slice(0, 60).map((e) => {
        const [x, y, w, h] = rect(e);
        const target = document.elementFromPoint(x + w / 2, y + h / 2);
        return [label(e), [x, y, w, h], target ? e.contains(target) : null];
      }),
      missingImages: Array.from(document.images).filter(
        (e) => shown(e) && e.complete && !e.naturalWidth,
      ).length,
      sample: document.body.innerText.slice(0, 420),
    };
  }
  measurements();
}
