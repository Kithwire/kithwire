import { Effect, Schema } from "effect";
import { KeyGenerations } from "./key-generations";

export class AuthorizationChanged extends Schema.TaggedError<AuthorizationChanged>()(
  "AuthorizationChanged",
  {},
) {}

export class GenerationCache<A> {
  private readonly generations = new KeyGenerations();
  private readonly entries = new Map<string, A>();
  private weight = 0;

  constructor(
    private readonly capacity: number,
    private readonly retain: (value: A) => boolean = () => true,
    private readonly budget = {
      capacity: Number.POSITIVE_INFINITY,
      weight: (_value: A) => 0,
    },
  ) {}

  capture(key: string): () => boolean {
    return this.generations.capture(key);
  }

  get(
    key: string,
    read: Effect.Effect<A>,
  ): Effect.Effect<A, AuthorizationChanged> {
    return Effect.gen({ self: this }, function* () {
      const existing = this.entries.get(key);
      if (existing !== undefined) {
        this.entries.delete(key);
        this.entries.set(key, existing);
        return existing;
      }
      const current = this.capture(key);
      const value = yield* read;
      if (!current()) return yield* new AuthorizationChanged();
      if (
        this.retain(value) &&
        this.budget.weight(value) <= this.budget.capacity
      ) {
        this.remove(key);
        this.entries.set(key, value);
        this.weight += this.budget.weight(value);
        this.evict();
      }
      return value;
    });
  }

  private evict(): void {
    while (
      this.entries.size > this.capacity ||
      this.weight > this.budget.capacity
    ) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.remove(oldest);
    }
  }

  private remove(key: string): void {
    const value = this.entries.get(key);
    if (value !== undefined) this.weight -= this.budget.weight(value);
    this.entries.delete(key);
  }

  invalidate(key: string): void {
    this.generations.invalidate(key);
    this.remove(key);
  }

  clear(): void {
    this.generations.clear();
    this.entries.clear();
    this.weight = 0;
  }
}
