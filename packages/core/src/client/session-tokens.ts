/**
 * Asks for a session token. Called with the token the gateway refused (401,
 * 4001) when one must be replaced, without an argument otherwise. A source
 * that holds tokens also tells whether a token is still the one it holds
 * (`isHeld`): the refusal of one it has already replaced is stale, and ends
 * nothing.
 */
export interface TokenSource {
  (rejected?: string): Promise<string>;
  isHeld?(token: string): boolean;
}

/**
 * The session token of the signed-in identity, held so that one token serves
 * every request and reconnect of that identity. A token belongs to the
 * identity named when it was asked for (`owner`); `undefined` names no
 * identity (a request before the first `connect`), and such a token is
 * never handed to the identity that signs in next. The host's provider is
 * asked only when the current owner holds no token: for its first request,
 * after `clear()`, and when a caller reports the held token refused.
 * Concurrent callers of one owner share one provider call. A token that
 * arrives after its owner changed is handed to the caller that asked but
 * never held.
 */
export class SessionTokens {
  private held: { owner: string; token: string } | undefined;
  private pending: { owner: string; token: Promise<string> } | undefined;

  constructor(
    private readonly provider: () => Promise<string>,
    private readonly owner: () => string | undefined,
  ) {}

  /** The owner key: an unbound request never shares with a named one. */
  private current(): string {
    const owner = this.owner();
    return owner === undefined ? "\u0000unbound" : `id:${owner}`;
  }

  /** The token to send; `rejected` names a token the gateway refused. */
  readonly get: TokenSource = Object.assign(
    (rejected?: string): Promise<string> => {
      const owner = this.current();
      if (this.held?.owner !== owner) this.held = undefined;
      if (rejected !== undefined && this.held?.token === rejected)
        this.held = undefined;
      if (this.held) return Promise.resolve(this.held.token);
      if (this.pending?.owner === owner) return this.pending.token;
      const token = this.provider().then(
        (value) => {
          if (this.pending?.token === token) {
            this.pending = undefined;
            if (this.current() === owner) this.held = { owner, token: value };
          }
          return value;
        },
        (error: unknown) => {
          if (this.pending?.token === token) this.pending = undefined;
          throw error;
        },
      );
      this.pending = { owner, token };
      return token;
    },
    {
      isHeld: (token: string): boolean =>
        this.held?.owner === this.current() && this.held.token === token,
    },
  );

  /** Forgets the held token: the next request asks the provider again. */
  clear(): void {
    this.held = undefined;
    this.pending = undefined;
  }
}
