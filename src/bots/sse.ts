import type { Response } from "express";

export type SseSend = (event: string, data: unknown) => void;

/** Opens an SSE response. Writes after the client leaves are dropped so the work behind it can finish. */
export function openSse(res: Response): SseSend {
  res.status(200);
  res.setHeader("content-type", "text/event-stream; charset=utf-8");
  res.setHeader("cache-control", "no-cache, no-transform");
  res.setHeader("x-accel-buffering", "no");
  res.flushHeaders();
  return (event, data) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

/**
 * Runs `work` behind an SSE response. Once the headers are out Nest can no longer answer with an error status, so a
 * failure becomes an `error` event and the stream always ends.
 */
export async function streamSse(res: Response, work: (send: SseSend) => Promise<void>): Promise<void> {
  const send = openSse(res);
  try {
    await work(send);
  } catch (err) {
    send("error", { message: (err as Error).message });
  } finally {
    res.end();
  }
}

export class SseIdleError extends Error {}

export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Splits an SSE byte stream into events; yields the raw chunks too so a proxy can forward them untouched. A stream
 * silent for `idleMs` is cancelled and throws SseIdleError, so a hung upstream can't hold its caller forever.
 */
export async function* readSse(body: ReadableStream<Uint8Array>, idleMs = Infinity): AsyncGenerator<{ chunk: Uint8Array; events: SseEvent[] }> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  try {
    for (;;) {
      const { done, value: chunk } = await readWithin(reader, idleMs);
      if (done) return;
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      const events = blocks.map((block) => {
        const lines = block.split("\n");
        return {
          event: lines.find((l) => l.startsWith("event:"))?.slice(6).trim() ?? "message",
          data: lines.filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join(""),
        };
      });
      yield { chunk, events };
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function readWithin(reader: ReadableStreamDefaultReader<Uint8Array>, idleMs: number) {
  if (!Number.isFinite(idleMs)) return reader.read();
  let timer: NodeJS.Timeout | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SseIdleError(`sin noticias en ${Math.round(idleMs / 60_000)} min`)), idleMs);
  });
  try {
    return await Promise.race([reader.read(), idle]);
  } finally {
    clearTimeout(timer);
  }
}

/** JSON from an SSE `data:` field, or null when it isn't JSON: one odd event must not end the stream. */
export function parseEventData<T>(data: string): T | null {
  try {
    return JSON.parse(data) as T;
  } catch {
    return null;
  }
}
