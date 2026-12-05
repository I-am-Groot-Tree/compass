interface ServerBreakerState {
  inflight: number;
  waiters: Array<() => void>;
  outcomes: boolean[];
  openedUntil: number;
}

export class BulkheadBreakerManager {
  private readonly states = new Map<string, ServerBreakerState>();
  private readonly windowSize: number;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(options?: { windowSize?: number; failureThreshold?: number; cooldownMs?: number }) {
    this.windowSize = options?.windowSize ?? 6;
    this.failureThreshold = options?.failureThreshold ?? 3;
    this.cooldownMs = options?.cooldownMs ?? 15000;
  }

  private state(serverId: string): ServerBreakerState {
    let current = this.states.get(serverId);
    if (!current) {
      current = { inflight: 0, waiters: [], outcomes: [], openedUntil: 0 };
      this.states.set(serverId, current);
    }
    return current;
  }

  isOpen(serverId: string): boolean {
    const st = this.states.get(serverId);
    if (!st) return false;
    if (st.openedUntil > Date.now()) return true;
    return false;
  }

  reset(serverId: string): void {
    this.states.delete(serverId);
  }

  async execute<T>(
    serverId: string,
    maxInflight: number,
    timeoutMs: number,
    task: () => Promise<T>,
  ): Promise<T> {
    if (this.isOpen(serverId)) {
      throw new Error("mcp_upstream_degraded");
    }
    const st = this.state(serverId);
    if (st.inflight >= maxInflight) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => {
            const idx = st.waiters.indexOf(onFree);
            if (idx >= 0) st.waiters.splice(idx, 1);
            reject(new Error("mcp_bulkhead_saturated"));
          },
          Math.min(timeoutMs, 3000),
        );
        function onFree() {
          clearTimeout(timer);
          resolve();
        }
        st.waiters.push(onFree);
      });
    }

    st.inflight += 1;
    try {
      const result = await Promise.race([
        task(),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("upstream_timeout")), timeoutMs);
        }),
      ]);
      this.recordOutcome(st, true);
      return result;
    } catch (err) {
      this.recordOutcome(st, false);
      throw err;
    } finally {
      st.inflight -= 1;
      const next = st.waiters.shift();
      if (next) next();
    }
  }

  private recordOutcome(st: ServerBreakerState, ok: boolean): void {
    st.outcomes.push(ok);
    if (st.outcomes.length > this.windowSize) {
      st.outcomes.shift();
    }
    const failures = st.outcomes.filter((x) => !x).length;
    if (st.outcomes.length >= this.failureThreshold && failures >= this.failureThreshold) {
      st.openedUntil = Date.now() + this.cooldownMs;
    }
  }
}
