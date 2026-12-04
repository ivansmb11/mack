import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { RfbClientFilter } from "../src/screen/rfb-filter.js";
import { createTestApp, dsaSpec } from "./helpers.js";

type TestApp = Awaited<ReturnType<typeof createTestApp>>;

const HANDSHAKE = Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([0])]);
const KEY_EVENT = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61]);
const POINTER_EVENT = Buffer.from([5, 0, 0, 10, 0, 10]);
const UPDATE_REQUEST = Buffer.from([3, 1, 0, 0, 0, 0, 5, 0xa0, 3, 0x84]);
const SET_ENCODINGS = Buffer.from([2, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 7]);

describe("RFB client filter", () => {
  it("lets screen updates through but drops keyboard and mouse while the bot holds the screen", () => {
    const filter = new RfbClientFilter(() => false);
    const out = filter.feed(Buffer.concat([HANDSHAKE, SET_ENCODINGS, KEY_EVENT, UPDATE_REQUEST, POINTER_EVENT]));
    expect(out.subarray(HANDSHAKE.length)).toEqual(Buffer.concat([SET_ENCODINGS, UPDATE_REQUEST]));
  });

  it("forwards input once Iván holds it, even when messages arrive split across frames", () => {
    let human = false;
    const filter = new RfbClientFilter(() => human);
    filter.feed(HANDSHAKE);
    human = true;
    const stream = Buffer.concat([KEY_EVENT, POINTER_EVENT]);
    const out = Buffer.concat([filter.feed(stream.subarray(0, 5)), filter.feed(stream.subarray(5))]);
    expect(out).toEqual(stream);
  });

  it("forces the shared flag so Iván's viewer never kicks another one out", () => {
    const out = new RfbClientFilter(() => true).feed(HANDSHAKE);
    expect(out.at(-1)).toBe(1);
  });

  it("refuses messages it cannot frame instead of forwarding them blind", () => {
    const filter = new RfbClientFilter(() => false);
    filter.feed(HANDSHAKE);
    expect(() => filter.feed(Buffer.from([42, 0, 0]))).toThrow(/unknown RFB client message type 42/);
  });
});

describe("A bot's screen", () => {
  let t: TestApp;
  afterEach(() => t?.app.close());

  it("is taken over by Iván and handed back to the bot", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec({ name: "dev" }));
    t.display.running.add("dev");

    expect((await t.api.get("/api/bots/dev/screen")).body).toMatchObject({ running: true, holder: "agent" });
    expect((await t.api.post("/api/bots/dev/screen/takeover")).body).toMatchObject({ holder: "human" });
    expect((await t.api.post("/api/bots/dev/screen/handback")).body).toMatchObject({ holder: "agent" });
  });

  it("does not exist for a bot that works on the Mac", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec({ name: "dev", computer: "mac" }));
    const res = await t.api.post("/api/bots/dev/screen/takeover");
    expect(res.status).toBe(400);
    expect(t.display.holders.has("dev")).toBe(false);
  });

  it("shows a thumbnail of the bot's screen, but never while Iván is typing on it", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    t = await createTestApp({ screenGrabber: async () => jpeg });
    await t.api.post("/api/agents", dsaSpec({ name: "dev" }));

    const shot = await t.api.get("/api/bots/dev/screen/thumbnail");
    expect(shot.status).toBe(200);
    expect(shot.headers["content-type"]).toBe("image/jpeg");

    await t.api.post("/api/bots/dev/screen/takeover");
    expect((await t.api.get("/api/bots/dev/screen/thumbnail")).status).toBe(204);
  });

  describe("live stream", () => {
    const open = (port: number, query: string) =>
      new Promise<{ ws: WebSocket; received: Buffer[]; closed: Promise<number> }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/bots/dev/screen/ws${query}`);
        const received: Buffer[] = [];
        const closed = new Promise<number>((done) => ws.on("close", (code) => done(code)));
        ws.on("message", (data) => received.push(data as Buffer));
        ws.on("open", () => resolve({ ws, received, closed }));
        ws.on("error", reject);
      });

    // `cat` stands in for Xvnc: whatever the filter lets through comes straight back.
    const echoApp = async () => {
      t = await createTestApp({ rfbConnector: () => spawn("cat", [], { stdio: ["pipe", "pipe", "ignore"] }) });
      await t.api.post("/api/agents", dsaSpec({ name: "dev" }));
      await t.app.listen(0, "127.0.0.1");
      return (t.app.getHttpServer().address() as AddressInfo).port;
    };

    const until = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
    };

    it("needs a fresh ticket from the authenticated API", async () => {
      const port = await echoApp();
      const { closed } = await open(port, "?ticket=forged");
      expect(await closed).toBe(4401);
    });

    it("reaches the screen with keys dropped until Iván takes over", async () => {
      const port = await echoApp();
      const { ticket } = (await t.api.post("/api/bots/dev/screen/ticket")).body;
      const { ws, received } = await open(port, `?ticket=${ticket}`);
      const echoed = () => Buffer.concat(received);

      ws.send(Buffer.concat([HANDSHAKE, KEY_EVENT, UPDATE_REQUEST]));
      await until(() => echoed().length >= HANDSHAKE.length + UPDATE_REQUEST.length);
      expect(echoed().subarray(HANDSHAKE.length)).toEqual(UPDATE_REQUEST);

      const leaseDir = join(t.hermes.profileDir("dev"), "bot-desktop");
      mkdirSync(leaseDir, { recursive: true });
      writeFileSync(join(leaseDir, "lease.json"), JSON.stringify({ holder: "human" }));
      await new Promise((r) => setTimeout(r, 300));
      ws.send(KEY_EVENT);
      await until(() => echoed().length >= HANDSHAKE.length + UPDATE_REQUEST.length + KEY_EVENT.length);
      expect(echoed().subarray(HANDSHAKE.length + UPDATE_REQUEST.length)).toEqual(KEY_EVENT);
      ws.close();
    });

    it("survives a malformed bot name in the stream URL", async () => {
      const port = await echoApp();
      const refused = await new Promise<boolean>((done) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/bots/%E0/screen/ws`);
        ws.on("error", () => done(true));
        ws.on("open", () => done(false));
      });
      expect(refused).toBe(true);
      expect((await t.api.get("/healthz")).status).toBe(200);
    });

    it("closes the stream instead of crashing when the relay cannot start", async () => {
      t = await createTestApp({ rfbConnector: () => spawn("/nonexistent/docker", [], { stdio: ["pipe", "pipe", "ignore"] }) });
      await t.api.post("/api/agents", dsaSpec({ name: "dev" }));
      await t.app.listen(0, "127.0.0.1");
      const port = (t.app.getHttpServer().address() as AddressInfo).port;
      const { ticket } = (await t.api.post("/api/bots/dev/screen/ticket")).body;
      const { closed } = await open(port, `?ticket=${ticket}`);
      expect(await closed).toBe(4001);
      expect((await t.api.get("/healthz")).status).toBe(200);
    });

    it("spends the ticket on first use", async () => {
      const port = await echoApp();
      const { ticket } = (await t.api.post("/api/bots/dev/screen/ticket")).body;
      (await open(port, `?ticket=${ticket}`)).ws.close();
      const { closed } = await open(port, `?ticket=${ticket}`);
      expect(await closed).toBe(4401);
    });
  });
});
