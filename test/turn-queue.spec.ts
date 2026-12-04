import { describe, expect, it } from "vitest";
import { TurnQueue, TurnQueueTimeoutError } from "../src/threads/turn-queue.js";

describe("TurnQueue", () => {
  it("lets Iván's turn skip ahead of waiting background turns, but not cut off the running one", async () => {
    const queue = new TurnQueue();
    const order: string[] = [];
    const releaseGroup = await queue.acquire("dev", "background", "grupo");
    const trigger = queue.acquire("dev", "background", "trigger").then((r) => (order.push("trigger"), r));
    const chat = queue.acquire("dev", "owner", "chat").then((r) => (order.push("chat"), r));

    expect(queue.running("dev")).toBe("grupo");
    releaseGroup();
    (await chat)();
    (await trigger)();
    expect(order).toEqual(["chat", "trigger"]);
    expect(queue.running("dev")).toBeNull();
  });

  it("keeps bots independent and gives up on a wait that runs too long", async () => {
    const queue = new TurnQueue();
    const releaseDev = await queue.acquire("dev", "background", "a");
    (await queue.acquire("finanzas", "background", "b"))();
    await expect(queue.acquire("dev", "background", "c", 10)).rejects.toBeInstanceOf(TurnQueueTimeoutError);
    releaseDev();
    (await queue.acquire("dev", "background", "d"))();
  });
});
