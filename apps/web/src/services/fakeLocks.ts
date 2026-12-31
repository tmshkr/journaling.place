type Callback = () => unknown;
interface Options {
  mode?: "exclusive" | "shared";
  signal?: AbortSignal;
}

/**
 * The parts of `navigator.locks` that the app uses, for tests. Every tab of a
 * test shares one. Node only has it from version 24.
 */
export class FakeLocks {
  private held: { name: string; mode: string }[] = [];
  private waiting: { name: string; mode: string; start: () => void }[] = [];

  request(name: string, ...rest: [Callback] | [Options, Callback]) {
    const callback = rest[rest.length - 1] as Callback;
    const options = (rest.length > 1 ? rest[0] : {}) as Options;
    const { mode = "exclusive", signal } = options;
    return new Promise((resolve, reject) => {
      const request = {
        name,
        mode,
        start: () => {
          const lock = { name, mode };
          this.held.push(lock);
          Promise.resolve()
            .then(callback)
            .then(resolve, reject)
            .finally(() => {
              this.held = this.held.filter((other) => other !== lock);
              this.grant();
            });
        },
      };
      this.waiting.push(request);
      signal?.addEventListener("abort", () => {
        if (!this.waiting.includes(request)) return;
        this.waiting = this.waiting.filter((other) => other !== request);
        reject(new DOMException("Aborted", "AbortError"));
      });
      this.grant();
    });
  }

  async query() {
    return { held: [...this.held], pending: [...this.waiting] };
  }

  /** Grants what can be granted, in the order it was asked for. */
  private grant() {
    for (const request of [...this.waiting]) {
      const { name, mode } = request;
      const first = this.waiting.find((other) => other.name === name);
      const holders = this.held.filter((lock) => lock.name === name);
      const isFree =
        !holders.length ||
        (mode === "shared" && holders.every((lock) => lock.mode === "shared"));
      if (first !== request || !isFree) continue;
      this.waiting = this.waiting.filter((other) => other !== request);
      request.start();
    }
  }
}
