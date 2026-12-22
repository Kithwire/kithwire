import type { Writable } from "node:stream";
import { Formatter, Logger } from "effect";

// What ties a log line to a request, a connection or a user. Written at the
// top level of the line; every other annotation stays under `annotations`.
const CORRELATION_FIELDS = ["requestId", "connId", "userId"] as const;

const isCorrelationField = (key: string) =>
  (CORRELATION_FIELDS as ReadonlyArray<string>).includes(key);

// One JSON object per record: the level, the message, the cause of an error
// and the correlation ids. The default output of Logger.formatStructured,
// with the correlation ids lifted out of `annotations`.
const jsonRecord = Logger.map(
  Logger.formatStructured,
  ({ annotations, ...record }) => {
    const entries = Object.entries(annotations);
    const rest = Object.fromEntries(
      entries.filter(([key]) => !isCorrelationField(key)),
    );
    return Formatter.formatJson({
      ...record,
      ...Object.fromEntries(entries.filter(([key]) => isCorrelationField(key))),
      ...(Object.keys(rest).length === 0 ? {} : { annotations: rest }),
    });
  },
);

// Replaces Effect's default logger. mergeWithExisting is off.
export const jsonLoggerLayer = (destination: Writable) =>
  Logger.layer([
    Logger.map(jsonRecord, (line) => {
      destination.write(`${line}\n`);
    }),
  ]);
