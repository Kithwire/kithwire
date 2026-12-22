import { Effect, Option, type Tracer } from "effect";
import { Statement } from "effect/sql";

// The repository method a statement ran for: its nearest
// `<Name>Repository.<method>` span (every repository method is an Effect.fn).
const repositoryMethod = (span: Tracer.AnySpan | undefined) => {
  let current = span;
  while (current !== undefined && current._tag === "Span") {
    if (/^\w+Repository\.\w+$/.test(current.name)) return current.name;
    current = Option.getOrUndefined(current.parent);
  }
  return "outside a repository";
};

// Runs ahead of the `count`th statement of a method (1-based), as an event
// landing while that read is in flight would; the statement then runs.
export type StatementHook = (count: number) => Effect.Effect<void>;

// Records every statement the real client executes, by repository method,
// through Effect's statement transformer (Statement.CurrentTransformer).
export const makeStatementProbe = () => {
  const spans: Array<{ method: string; span: Tracer.Span }> = [];
  const compiled = new Map<string, readonly [string, ReadonlyArray<unknown>]>();
  const hooks = new Map<string, StatementHook>();
  const counts = new Map<string, number>();

  const transformer: Statement.Transformer = (statement, _sql, _fiber, span) =>
    Effect.suspend(() => {
      const method = repositoryMethod(Option.getOrUndefined(span.parent));
      spans.push({ method, span });
      compiled.set(method, statement.compile());
      const count = (counts.get(method) ?? 0) + 1;
      counts.set(method, count);
      const hook = hooks.get(method);
      return Effect.as(hook ? hook(count) : Effect.void, statement);
    });

  return {
    transformer,
    // The methods of the statements run since the last clear, in order.
    get statements(): ReadonlyArray<string> {
      return spans.map(({ method }) => method);
    },
    clear() {
      spans.length = 0;
    },
    // The SQL and parameters of the method's latest statement.
    compiledFor: (method: string) => compiled.get(method),
    inFlight: () =>
      spans.filter(({ span }) => span.status._tag !== "Ended").length,
    // Replaces the method's hook; its statements are counted from here.
    before(method: string, hook: StatementHook | undefined) {
      counts.set(method, 0);
      if (hook) hooks.set(method, hook);
      else hooks.delete(method);
    },
  };
};

// Statements a test runs itself (seeding, persisted changes) bypass the probe.
export const unprobed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Statement.CurrentTransformer, undefined);
