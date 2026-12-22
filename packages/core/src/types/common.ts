export type Unsubscribe = () => void;

export interface CursorPaginationParams {
  before?: number;
  after?: number;
  limit?: number;
}
