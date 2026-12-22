// Structural checks for response bodies: a Check narrows `unknown` to the wire
// type the Admin API documents, or throws a ShapeError naming the field.

/** A value at `path` that is not the `expected` kind. */
export class ShapeError extends Error {
  constructor(
    readonly path: string,
    readonly expected: string,
  ) {
    super(`${path} is not ${expected}`);
    this.name = "ShapeError";
  }
}

export type Check<T> = (value: unknown, path: string) => T;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const string: Check<string> = (value, path) => {
  if (typeof value !== "string") throw new ShapeError(path, "a string");
  return value;
};

export const integer: Check<number> = (value, path) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new ShapeError(path, "an integer");
  return value;
};

// The latest and earliest instants a Date can hold, in milliseconds.
const DATE_RANGE_MS = 8.64e15;

/** An instant as milliseconds since the epoch. */
export const epochMillis: Check<number> = (value, path) => {
  const ms = integer(value, path);
  if (Math.abs(ms) > DATE_RANGE_MS) throw new ShapeError(path, "a timestamp");
  return ms;
};

/** An instant as text, as the gateway writes it: an ISO 8601 date-time. */
export const timestamp: Check<string> = (value, path) => {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value)))
    throw new ShapeError(path, "a timestamp");
  return value;
};

export const boolean: Check<boolean> = (value, path) => {
  if (typeof value !== "boolean") throw new ShapeError(path, "a boolean");
  return value;
};

/** Free-form JSON, such as metadata: any object that is not an array. */
export const jsonObject: Check<{ readonly [key: string]: unknown }> = (
  value,
  path,
) => {
  if (!isRecord(value)) throw new ShapeError(path, "an object");
  return value;
};

/** No body, as a 204 answers. */
export const nothing: Check<undefined> = (value, path) => {
  if (value !== undefined) throw new ShapeError(path, "empty");
  return undefined;
};

export const literal =
  <const T extends string | boolean>(...options: readonly T[]): Check<T> =>
  (value, path) => {
    const found = options.find((option) => option === value);
    if (found === undefined)
      throw new ShapeError(path, `one of ${options.join(", ")}`);
    return found;
  };

export const nullable =
  <T>(check: Check<T>): Check<T | null> =>
  (value, path) =>
    value === null ? null : check(value, path);

export const optional =
  <T>(check: Check<T>): Check<T | undefined> =>
  (value, path) =>
    value === undefined ? undefined : check(value, path);

export const array =
  <T>(item: Check<T>): Check<readonly T[]> =>
  (value, path) => {
    if (!Array.isArray(value)) throw new ShapeError(path, "an array");
    return value.map((entry, index) => item(entry, `${path}[${index}]`));
  };

/**
 * An object with every field of `T`, each checked; fields the shape does not
 * name are dropped, so a gateway that adds one does not break this SDK.
 */
export const object =
  <T extends object>(
    shape: {
      readonly [K in keyof T]-?: Check<T[K]>;
    },
  ): Check<T> =>
  (value, path) => {
    if (!isRecord(value)) throw new ShapeError(path, "an object");
    const checked: Record<string, unknown> = {};
    for (const key in shape) {
      const field = shape[key](value[key], `${path}.${key}`);
      if (field !== undefined) checked[key] = field;
    }
    // Every field of T was checked by T's own shape just above.
    return checked as T;
  };
