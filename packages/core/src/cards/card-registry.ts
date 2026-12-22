/**
 * The registry keys of the renderers for an Agent's reasoning and activity.
 * Only the Agent presentation dispatches to them, and only for a sender who
 * is an Agent participant of the channel: a custom message whose
 * `customType` names one of them is not a card.
 */
export const AGENT_RENDERER_KEYS: readonly string[] = [
  "agent.reasoning",
  "agent.activity",
];

/** Whether `customType` is reserved for the Agent presentation. */
export function isAgentRendererKey(customType: string): boolean {
  return AGENT_RENDERER_KEYS.includes(customType);
}

/** Renderers keyed by `customType` (or a reserved agent key); SDKs fix `Renderer`. */
export class CardRegistry<Renderer> {
  private readonly renderers = new Map<string, Renderer>();

  /** `fallback` answers for the types this registry has no renderer for. */
  constructor(
    renderers: Record<string, Renderer> = {},
    private readonly fallback?: CardRegistry<Renderer> | null,
  ) {
    for (const [customType, renderer] of Object.entries(renderers))
      this.register(customType, renderer);
  }

  register(customType: string, renderer: Renderer): void {
    this.renderers.set(customType, renderer);
  }

  /**
   * The renderer for a custom message of `customType`: never one registered
   * under a reserved Agent key (`isAgentRendererKey`), which any member
   * could otherwise reach by sending a message with that type.
   */
  cardFor(customType: string): Renderer | undefined {
    return isAgentRendererKey(customType) ? undefined : this.get(customType);
  }

  get(customType: string): Renderer | undefined {
    return this.renderers.get(customType) ?? this.fallback?.get(customType);
  }

  has(customType: string): boolean {
    return (
      this.renderers.has(customType) ||
      (this.fallback?.has(customType) ?? false)
    );
  }
}
