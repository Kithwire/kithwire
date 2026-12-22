export type Cell = string | number | undefined;

export const format = (value: Cell): string => {
  if (value === undefined) return "–";
  if (typeof value === "string") return value;
  if (Number.isInteger(value)) return String(value);
  return Math.abs(value) < 0.01 ? value.toExponential(2) : value.toFixed(2);
};

export function table(headers: string[], rows: Cell[][]): string {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(format).join(" | ")} |`),
  ].join("\n");
}
