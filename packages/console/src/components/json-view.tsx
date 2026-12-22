import { strings } from "@/strings";

/** Read-only JSON, e.g. metadata the framework never interprets. */
export function JsonView({ value }: { value: unknown }) {
  const empty =
    value === null ||
    value === undefined ||
    (typeof value === "object" && Object.keys(value).length === 0);
  if (empty)
    return (
      <p className="text-sm text-muted-foreground">{strings.common.none}</p>
    );
  return (
    <pre className="max-h-64 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}
