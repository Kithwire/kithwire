// A deadline and what is due at it, with its place in the heap (-1 once out).
export interface Deadline<T> {
  readonly at: number;
  readonly value: T;
  index: number;
}

// Deadlines, earliest first: a binary min-heap whose entries know their
// place, so that any one leaves in O(log n). Plain data, no Effect: every
// method is one synchronous step.
export class DeadlineHeap<T> {
  private readonly entries: Array<Deadline<T>> = [];

  get size(): number {
    return this.entries.length;
  }

  add(at: number, value: T): Deadline<T> {
    const entry: Deadline<T> = { at, value, index: this.entries.length };
    this.entries.push(entry);
    this.siftUp(entry.index);
    return entry;
  }

  earliest(): Deadline<T> | undefined {
    return this.entries[0];
  }

  // Takes out the entries due at or before `now`, earliest first.
  takeDue(now: number): Array<T> {
    const due: Array<T> = [];
    for (let first = this.earliest(); first && first.at <= now; ) {
      this.remove(first);
      due.push(first.value);
      first = this.earliest();
    }
    return due;
  }

  // Removing an entry that is already out does nothing.
  remove(entry: Deadline<T>): void {
    const { index } = entry;
    if (index < 0 || this.entries[index] !== entry) return;
    entry.index = -1;
    const last = this.entries.pop() as Deadline<T>;
    if (last === entry) return;
    this.place(last, index);
    this.siftDown(index);
    this.siftUp(last.index);
  }

  private at(index: number): number {
    return (this.entries[index] as Deadline<T>).at;
  }

  private place(entry: Deadline<T>, index: number): void {
    this.entries[index] = entry;
    entry.index = index;
  }

  private siftUp(start: number): void {
    let index = start;
    const entry = this.entries[index] as Deadline<T>;
    while (index > 0) {
      const parentIndex = (index - 1) >> 1;
      const parent = this.entries[parentIndex] as Deadline<T>;
      if (parent.at <= entry.at) break;
      this.place(parent, index);
      index = parentIndex;
    }
    this.place(entry, index);
  }

  private siftDown(start: number): void {
    let index = start;
    const entry = this.entries[index] as Deadline<T>;
    const count = this.entries.length;
    for (;;) {
      const left = 2 * index + 1;
      if (left >= count) break;
      const right = left + 1;
      const child =
        right < count && this.at(right) < this.at(left) ? right : left;
      const smaller = this.entries[child] as Deadline<T>;
      if (smaller.at >= entry.at) break;
      this.place(smaller, index);
      index = child;
    }
    this.place(entry, index);
  }
}
