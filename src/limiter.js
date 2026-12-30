/** Shared request queue: grows while the server is happy, halves on throttling. */
class Limiter {
  constructor(max, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now()) {
    this.now = now;
    this.pausedUntil = 0;
    this.requests = 0;
    this.max = max;
    this.limit = Math.ceil(max / 2);
    this.active = 0;
    this.waiting = [];
    this.sleep = sleep;
  }
  async run(task) {
    for (; ; ) {
      const pause = this.pausedUntil - this.now();
      if (pause > 0) await this.sleep(pause);
      else if (this.active >= Math.floor(this.limit)) await new Promise((r) => this.waiting.push(r));
      else break;
    }
    this.active++;
    this.requests++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.splice(0).forEach((r) => r());
    }
  }
  wrap(transport) {
    return async (request) => {
      for (let attempt = 0; ; attempt++) {
        let response, failure;
        try {
          response = await this.run(() => transport(request));
        } catch (error) {
          failure = error;
        }
        const status = response?.status;
        const retry = failure ? request.method === "GET" || request.method === "PROPFIND" : status === 429 || status === 500 || status === 502 || status === 503;
        if (!retry) {
          if (failure) throw failure;
          this.limit = Math.min(this.max, this.limit + 1 / this.limit);
          return response;
        }
        const wait = (response?.retryAfter ? Math.min(60, response.retryAfter) * 1e3 : 500 * 2 ** attempt) + Math.random() * 250;
        if (status === 429 || status === 503) {
          this.limit = Math.max(1, this.limit / 2);
          this.pausedUntil = Math.max(this.pausedUntil, this.now() + wait);
        }
        if (attempt >= 3) {
          if (failure) throw failure;
          return response;
        }
        this.onRetry?.(status || 0);
        if (status !== 429 && status !== 503) await this.sleep(wait);
      }
    };
  }
}

export { Limiter };
