/** A fetch for ClientDeps/HttpClient whose responses a test chooses with `use`. */
export class FetchStub {
  private respond: typeof fetch = async (input) => {
    throw new Error(`No response stubbed for ${String(input)}`);
  };
  readonly fetch: typeof fetch = (input, init) => this.respond(input, init);

  use(respond: typeof fetch): void {
    this.respond = respond;
  }
}
