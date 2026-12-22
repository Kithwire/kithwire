// The browser location as the mocked `next/navigation` sees it. Tests set the
// page they render and read where the Console navigated.
type Listener = () => void;

const listeners = new Set<Listener>();
const emit = () => {
  for (const listener of listeners) listener();
};

export const navigation = {
  pathname: "/",
  search: new URLSearchParams(),
  visited: [] as string[],
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  reset(pathname = "/", search: Record<string, string> = {}) {
    this.pathname = pathname;
    this.search = new URLSearchParams(search);
    this.visited = [];
  },
  /** Simulates browser navigation (e.g. Back/Forward) and notifies subscribers. */
  navigate(pathname: string, search: Record<string, string> = {}) {
    this.pathname = pathname;
    this.search = new URLSearchParams(search);
    emit();
  },
  go(url: string) {
    this.visited.push(url);
    const parsed = new URL(url, "http://console.test");
    this.pathname = parsed.pathname;
    this.search = new URLSearchParams(parsed.search);
    emit();
  },
  get current(): string | undefined {
    return this.visited.at(-1);
  },
};
