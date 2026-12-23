import { strings } from "@/strings";

const TEXTS: Readonly<Record<string, string>> = strings.push.errors;

/** What a push error class means; the class itself when it is a new one. */
export const pushErrorText = (error: string): string =>
  Object.hasOwn(TEXTS, error) ? (TEXTS[error] ?? error) : error;
