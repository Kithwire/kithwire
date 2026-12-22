// A keyset page read with one row more than its limit: the rows to answer,
// and the position after the last of them when more follow.
export const keysetPage = <Row, Position>(
  rows: ReadonlyArray<Row>,
  limit: number,
  positionOf: (row: Row) => Position,
): {
  readonly items: ReadonlyArray<Row>;
  readonly next: Position | undefined;
} => {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    next:
      rows.length > limit && last !== undefined ? positionOf(last) : undefined,
  };
};

// A timestamp and an id: created_at in whole microseconds since the epoch,
// exact where a Date would round to milliseconds.
export interface TimePosition {
  readonly createdUs: number;
  readonly id: string;
}

// A timestamptz column as whole microseconds since the epoch, in SQL.
export const MICROSECONDS_COLUMN = (column: string) =>
  `(extract(epoch FROM ${column}) * 1000000)::int8`;

// A LIKE pattern matching values that start with `prefix` literally.
export const likePrefix = (prefix: string) =>
  `${prefix.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
