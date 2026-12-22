// The Console's configuration rules, which config.ts applies. Kept free of
// imports, @kithwire/chat-core above all, so setup scripts can check a .env
// with them before any package is built. CONSOLE_AUTH_SECRET itself follows
// auth/secret-rules.ts.

const SWITCH_VALUES: ReadonlyMap<string, boolean> = new Map([
  ["true", true],
  ["1", true],
  ["yes", true],
  ["on", true],
  ["false", false],
  ["0", false],
  ["no", false],
  ["off", false],
]);

// What a switch that parseSwitch refuses must be.
export const SWITCH_PROBLEM = "must be true or false (or 1/0, yes/no, on/off)";

// A switch such as CONSOLE_ENABLED: true/false, 1/0, yes/no or on/off in any
// case, `fallback` when unset or blank, undefined for anything else.
export const parseSwitch = (
  value: string | undefined,
  fallback: boolean,
): boolean | undefined => {
  const text = (value ?? "").trim().toLowerCase();
  return text === "" ? fallback : SWITCH_VALUES.get(text);
};
