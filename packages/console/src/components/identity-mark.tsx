import { cn } from "@/lib/utils";

const tones = [
  "bg-status-info-bg text-status-info-fg",
  "bg-status-success-bg text-status-success-fg",
  "bg-status-warning-bg text-status-warning-fg",
  "bg-status-destructive-bg text-status-destructive-fg",
];

// Stable across filters and pagination. Names are display text, never image URLs.
export function identityIndex(id: string, count: number) {
  let index = 0;
  for (const ch of id) index = (index * 31 + ch.charCodeAt(0)) % count;
  return index;
}

export function IdentityMark({
  name,
  id,
  className,
}: {
  name: string;
  id: string;
  className?: string;
}) {
  const initials = (name.trim() || id)
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-grid size-8 shrink-0 place-items-center overflow-hidden rounded-full text-xs font-semibold",
        tones[identityIndex(id, tones.length)],
        className,
      )}
    >
      {initials}
    </span>
  );
}
