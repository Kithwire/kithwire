import type { ReactTestInstance } from "react-test-renderer";

/** Whether `node` is the host element `name` (`"Text"`, `"Image"`...). */
export function isHost(node: ReactTestInstance, name: string): boolean {
  return typeof node.type === "string" && node.type === name;
}

/** Host elements (`View`, `Text`, `Pressable`...) as the native side receives them. */
export function hostNodes(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAll((node) => typeof node.type === "string");
}

function textContent(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

/** The text of every host `Text` element, in render order. */
export function visibleTexts(root: ReactTestInstance): string[] {
  return hostNodes(root)
    .filter((node) => isHost(node, "Text"))
    .map(textContent)
    .filter((text) => text !== "");
}

/** The host element announced with `label`; throws when there is none. */
export function byLabel(root: ReactTestInstance, label: string) {
  const match = hostNodes(root).find(
    (node) => node.props["accessibilityLabel"] === label,
  );
  if (!match) throw new Error(`No element labelled ${JSON.stringify(label)}`);
  return match;
}

/** The host element with `testID`; throws when there is none. */
export function byTestId(root: ReactTestInstance, testID: string) {
  const match = hostNodes(root).find((node) => node.props["testID"] === testID);
  if (!match) throw new Error(`No element with testID ${testID}`);
  return match;
}

/** Host elements with `accessibilityRole`. */
export function byRole(root: ReactTestInstance, role: string) {
  return hostNodes(root).filter(
    (node) => node.props["accessibilityRole"] === role,
  );
}

/** The button whose visible text is `text`; throws when there is none. */
export function buttonWithText(root: ReactTestInstance, text: string) {
  const match = byRole(root, "button").find((node) =>
    visibleTexts(node).includes(text),
  );
  if (!match) throw new Error(`No button showing ${JSON.stringify(text)}`);
  return match;
}

/** A host element's style flattened as React Native applies it (unpressed). */
export function flatStyle(style: unknown): Record<string, unknown> {
  if (typeof style === "function") return flatStyle(style({ pressed: false }));
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatStyle));
  return style && typeof style === "object"
    ? (style as Record<string, unknown>)
    : {};
}
