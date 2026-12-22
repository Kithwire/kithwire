import type React from "react";

const paths = {
  file: "M14 2 L5 2 L5 22 L19 22 L19 7 L14 2 L14 7 L19 7 M8 12 L16 12 M8 16 L15 16",
  play: "M8 4 L20 12 L8 20 L8 4",
  download: "M12 3 L12 16 M7 11 L12 16 L17 11 M4 18 L4 22 L20 22 L20 18",
  send: "M12 20 L12 4 M5 11 L12 4 L19 11",
  attach:
    "M16 6 L7 15 L7 18 L10 18 L20 8 L20 4 L17 1 L13 1 L3 11 L2 15 L3 19 L6 22 L10 22 L14 20 L22 12",
  check: "M4 12 L9 17 L20 6",
  checks: "M2 12 L7 17 L18 6 M12 17 L22 7",
  retry: "M20 7 L16 3 L9 3 L4 7 L3 14 L7 20 L15 21 L20 17 M20 2 L20 8 L14 8",
  chevron: "M9 5 L16 12 L9 19",
  close: "M5 5 L19 19 M19 5 L5 19",
  back: "M15 5 L8 12 L15 19",
  pending:
    "M12 5 L12 12 L17 15 M12 2 L19 5 L22 12 L19 19 L12 22 L5 19 L2 12 L5 5 L12 2",
  running: "M12 3 A9 9 0 0 1 12 21 A9 9 0 0 1 12 3 Z",
  error: "M12 3 L22 21 L2 21 L12 3 M12 9 L12 14 M12 17 L12 18",
  more: "M12 5 A1 1 0 1 0 12 7 A1 1 0 1 0 12 5 M12 11 A1 1 0 1 0 12 13 A1 1 0 1 0 12 11 M12 17 A1 1 0 1 0 12 19 A1 1 0 1 0 12 17",
} as const;

/** Solid regions drawn under the stroke, e.g. the half-filled `running` disc. */
const fills: Partial<Record<keyof typeof paths, string>> = {
  running: "M12 3 A9 9 0 0 1 12 21 Z",
};

/** Names accepted by {@link KithwireIcon}. */
export type KithwireIconName = keyof typeof paths;

/**
 * Decorative 20px stroke icon used by the SDK components. Icons are
 * `aria-hidden`; pair them with visible text or an accessible label.
 */
export function KithwireIcon({
  name,
  ...props
}: { name: KithwireIconName } & React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {fills[name] && (
        <path d={fills[name]} fill="currentColor" stroke="none" />
      )}
      <path d={paths[name]} />
    </svg>
  );
}
