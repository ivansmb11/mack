import { EventEmitter } from "node:events";
import type { Response } from "express";
import { describe, expect, it } from "vitest";
import { parseEventData, readSse, SseIdleError, streamSse } from "../src/bots/sse.js";

const encoder = new TextEncoder();

function fakeResponse() {
  const written: string[] = [];
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false,
    destroyed: false,
    status: () => res,
    setHeader: () => res,
    flushHeaders: () => undefined,
    write: (chunk: string) => written.push(chunk),
    end: () => {
      res.writableEnded = true;
    },
  });
  return { res: res as unknown as Response & { writableEnded: boolean }, written };
}

describe("SSE streams", () => {
  it("turns a failure after the headers into an error event and still ends the stream", async () => {
    const { res, written } = fakeResponse();
    await streamSse(res, async (send) => {
      send("message", { ok: true });
      throw new Error("se borró el grupo");
    });
    expect(written.join("")).toContain('event: error\ndata: {"message":"se borró el grupo"}');
    expect(res.writableEnded).toBe(true);
  });

  it("splits events across chunks", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode("event: a\ndata: 1\n\nevent: b\nda"));
        c.enqueue(encoder.encode("ta: 2\n\n"));
        c.close();
      },
    });
    const events = [];
    for await (const { events: e } of readSse(body)) events.push(...e);
    expect(events).toEqual([
      { event: "a", data: "1" },
      { event: "b", data: "2" },
    ]);
  });

  it("gives up on an upstream that goes silent and cancels it", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode("event: a\ndata: 1\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const read = async () => {
      for await (const _ of readSse(body, 30)) void _;
    };
    await expect(read()).rejects.toBeInstanceOf(SseIdleError);
    expect(cancelled).toBe(true);
  });

  it("skips event data that isn't JSON instead of throwing", () => {
    expect(parseEventData("<html>")).toBeNull();
    expect(parseEventData<{ a: number }>('{"a":1}')).toEqual({ a: 1 });
  });
});
