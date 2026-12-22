import type { ReactTestInstance } from "react-test-renderer";

function textContent(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

/** All text rendered under `root`, as a screen reader would read it in order. */
export function renderedText(root: ReactTestInstance): string {
  return textContent(root);
}

/** DOM elements with `role` (explicit, or implied by `button`/`a[href]`). */
export function byRole(root: ReactTestInstance, role: string) {
  return root.findAll((node) => {
    if (typeof node.type !== "string") return false;
    if (node.props["role"] === role) return true;
    if (role === "button") return node.type === "button";
    if (role === "link") return node.type === "a" && "href" in node.props;
    return false;
  });
}

/** The element named `label` by `aria-label` or its text; throws when there is none. */
export function byName(root: ReactTestInstance, label: string) {
  const match = root.find(
    (node) =>
      typeof node.type === "string" &&
      (node.props["aria-label"] === label ||
        ((node.type === "button" || node.type === "a") &&
          textContent(node).trim() === label)),
  );
  return match;
}
