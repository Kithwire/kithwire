export function positiveNumber(text: string | undefined, flag: string): number {
  const value = Number(text);
  if (text === undefined || !Number.isFinite(value) || value <= 0)
    throw new Error(`${flag} must be a positive number (got ${text})`);
  return value;
}

export function positiveInt(text: string | undefined, flag: string): number {
  const value = positiveNumber(text, flag);
  if (!Number.isInteger(value))
    throw new Error(`${flag} must be an integer (got ${text})`);
  return value;
}

export function nonNegativeNumber(
  text: string | undefined,
  flag: string,
): number {
  const value = Number(text);
  if (text === undefined || !Number.isFinite(value) || value < 0)
    throw new Error(`${flag} must be zero or more (got ${text})`);
  return value;
}

/** `2048-5120` or a single `4096`. */
export function range(
  text: string,
  flag: string,
): { min: number; max: number } {
  const [low, high = low] = text.split("-");
  const min = positiveInt(low, flag);
  const max = positiveInt(high, flag);
  if (max < min) throw new Error(`${flag}: ${max} is below ${min}`);
  return { min, max };
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
