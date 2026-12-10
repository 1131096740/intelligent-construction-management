import { ServiceUnavailableException } from "@nestjs/common";
import { ConcurrencyGate } from "./concurrency-gate";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ConcurrencyGate", () => {
  it("enforces maxConcurrency and wakes queued callers in FIFO order", async () => {
    const gate = new ConcurrencyGate({
      name: "test-gate",
      maxConcurrency: 2,
      maxQueueSize: 4,
      queueTimeoutMs: 5_000
    });

    const d1 = deferred();
    const d2 = deferred();
    const order: string[] = [];

    const p1 = gate.run(async () => {
      order.push("start-1");
      await d1.promise;
      order.push("end-1");
      return 1;
    });
    const p2 = gate.run(async () => {
      order.push("start-2");
      await d2.promise;
      order.push("end-2");
      return 2;
    });
    const p3 = gate.run(async () => {
      order.push("start-3");
      return 3;
    });
    const p4 = gate.run(async () => {
      order.push("start-4");
      return 4;
    });

    await Promise.resolve();
    expect(gate.stats()).toEqual({ active: 2, queued: 2, maxConcurrency: 2, maxQueueSize: 4 });
    expect(order).toEqual(["start-1", "start-2"]);

    d1.resolve();
    await expect(p1).resolves.toBe(1);
    await expect(p3).resolves.toBe(3);
    await expect(p4).resolves.toBe(4);

    d2.resolve();
    await expect(p2).resolves.toBe(2);
    expect(order).toEqual(["start-1", "start-2", "end-1", "start-3", "start-4", "end-2"]);
    expect(gate.stats().active).toBe(0);
    expect(gate.stats().queued).toBe(0);
  });

  it("fails fast with HTTP 503 when queue is full", async () => {
    const gate = new ConcurrencyGate({
      name: "full-gate",
      maxConcurrency: 1,
      maxQueueSize: 1,
      queueTimeoutMs: 5_000,
      busyMessage: "服务正忙，请稍后重试"
    });

    const release1 = await gate.acquire();
    const queued = gate.acquire();

    await expect(gate.acquire()).rejects.toMatchObject({
      status: 503,
      message: "服务正忙，请稍后重试"
    });

    release1();
    const release2 = await queued;
    release2();
    expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
  });

  it("rejects queued waiters with HTTP 503 on queue timeout without leaking slots", async () => {
    const gate = new ConcurrencyGate({
      name: "timeout-gate",
      maxConcurrency: 1,
      maxQueueSize: 2,
      queueTimeoutMs: 30,
      busyMessage: "排队超时，请稍后重试"
    });

    const release1 = await gate.acquire();
    await expect(gate.acquire()).rejects.toThrow(ServiceUnavailableException);
    expect(gate.stats()).toMatchObject({ active: 1, queued: 0 });

    release1();
    expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
  });

  it("removes aborted waiters from the queue cleanly", async () => {
    const gate = new ConcurrencyGate({
      name: "abort-gate",
      maxConcurrency: 1,
      maxQueueSize: 2,
      queueTimeoutMs: 5_000
    });
    const release1 = await gate.acquire();
    const controller = new AbortController();
    const waiting = gate.acquire({ signal: controller.signal });

    expect(gate.stats().queued).toBe(1);
    controller.abort();
    await expect(waiting).rejects.toThrow("等待已取消");
    expect(gate.stats().queued).toBe(0);

    // Release is idempotent
    release1();
    release1();
    expect(gate.stats().active).toBe(0);
  });
});
