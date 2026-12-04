import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestApp, dsaSpec } from "./helpers.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
afterEach(() => t?.app.close());

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const auth = { authorization: `Bearer ${"t".repeat(64)}` };

describe("Chat attachments", () => {
  async function setup() {
    const sent: unknown[] = [];
    const stored: { id: number; role: string; content: string; tool_calls: null; tool_name: null; timestamp: number }[] = [];
    t = await createTestApp({
      fetch: async (url, init) => {
        const path = String(url);
        if (path.endsWith("/api/sessions")) return new Response("{}", { status: 201 });
        if (path.includes("/messages")) return Response.json({ data: [...stored].reverse() });
        sent.push(JSON.parse(String(init!.body)).message);
        return new Response("event: done\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });
      },
    });
    await t.api.post("/api/agents", dsaSpec());
    return { sent, stored, docs: join(t.hermes.profileDir("finanzas"), "cache", "documents") };
  }

  it("sends images as vision parts and files as a path the bot can open", async () => {
    const { sent } = await setup();

    await t.api.post("/api/bots/finanzas/chat", {
      message: "revisa esto",
      attachments: [
        { name: "ticket.png", type: "image/png", data: PNG },
        { name: "../../estado de cuenta.csv", type: "text/csv", data: Buffer.from("fecha,monto\n1,20").toString("base64") },
      ],
    });

    const [text, image] = sent[0] as [{ type: string; text: string }, { image_url: { url: string } }];
    const filePath = text.text.match(/\[Archivo adjunto: (.+)\]/)![1];
    expect(text.text).toMatch(/^revisa esto\n\n\[Archivo adjunto: /);
    expect(filePath).toMatch(/cache\/documents\/mack-uploads\/[^/]+\/estado de cuenta\.csv$/);
    expect(readFileSync(filePath, "utf8")).toBe("fecha,monto\n1,20");
    expect(image.image_url.url).toBe(`data:image/png;base64,${PNG}`);
  });

  it("shows stored attachments apart from the text and serves only files inside the profile", async () => {
    const { sent, stored, docs } = await setup();
    await t.api.post("/api/bots/finanzas/chat", { attachments: [{ name: "notas.txt", type: "text/plain", data: Buffer.from("hola").toString("base64") }] });
    const filePath = (sent[0] as string).match(/\[Archivo adjunto: (.+)\]/)![1];
    stored.push({
      id: 1,
      role: "user",
      content: `${sent[0]}\n\n[Image attached at: ${docs}/native-inputs/abc/api_abc.png]\n[screenshot]`,
      tool_calls: null,
      tool_name: null,
      timestamp: 1,
    });

    const [message] = (await t.api.get("/api/bots/finanzas/messages")).body;
    const file = message.attachments.find((a: { kind: string }) => a.kind === "file");
    const download = await t.http.get(`/api/bots/finanzas/attachments?path=${encodeURIComponent(file.path)}`).set(auth);

    expect(message.content).toBe("");
    expect(message.attachments).toEqual([
      { kind: "file", name: "notas.txt", path: expect.stringMatching(/^cache\/documents\/mack-uploads\/.+\/notas\.txt$/) },
      { kind: "image", name: "imagen", path: "cache/documents/native-inputs/abc/api_abc.png" },
    ]);
    expect(filePath.endsWith(file.path)).toBe(true);
    expect(download.text).toBe("hola");
    expect((await t.http.get("/api/bots/finanzas/attachments?path=../../.env").set(auth)).status).toBe(400);
  });

  it("won't serve a link the bot planted in its workspace that points outside it", async () => {
    await setup();
    const profile = t.hermes.profileDir("finanzas");
    writeFileSync(join(profile, "secreto.txt"), "API_SERVER_KEY=no");
    mkdirSync(join(profile, "workspace", "salida"), { recursive: true });
    symlinkSync(join(profile, "secreto.txt"), join(profile, "workspace", "salida", "reporte.txt"));

    const download = await t.http.get(`/api/bots/finanzas/attachments?path=${encodeURIComponent("workspace/salida/reporte.txt")}`).set(auth);

    expect(download.status).toBe(400);
    expect(download.text).not.toContain("API_SERVER_KEY");
  });

  it("needs a message or an attachment", async () => {
    await setup();
    expect((await t.api.post("/api/bots/finanzas/chat", { message: "  " })).status).toBe(400);
  });

  it("turns files the bot points at into attachments: PDFs from its workspace and screenshots from its cache", async () => {
    const { stored } = await setup();
    await t.api.post("/api/bots/finanzas/chat", { message: "mándame el reporte" });
    const profile = t.hermes.profileDir("finanzas");
    mkdirSync(join(profile, "workspace", "salida"), { recursive: true });
    mkdirSync(join(profile, "images"), { recursive: true });
    writeFileSync(join(profile, "workspace", "salida", "reporte.pdf"), "%PDF-1.7");
    writeFileSync(join(profile, "images", "captura.png"), Buffer.from(PNG, "base64"));
    writeFileSync(join(profile, "auth.json"), "{}");
    stored.push({
      id: 1,
      role: "assistant",
      content: [
        "Listo, aquí está el reporte:",
        "MEDIA:/workspace/salida/reporte.pdf",
        `Y lo que veo en pantalla: ${join(profile, "images", "captura.png")}`,
        "El script: `python3 /workspace/salida/reporte.pdf` y no existe /workspace/salida/otro.pdf ni " + join(profile, "auth.json"),
      ].join("\n"),
      tool_calls: null,
      tool_name: null,
      timestamp: 1,
    });

    const [message] = (await t.api.get("/api/bots/finanzas/messages")).body.slice(-1);

    expect(message.attachments).toEqual([
      { kind: "file", name: "reporte.pdf", path: "workspace/salida/reporte.pdf" },
      { kind: "image", name: "captura.png", path: "images/captura.png" },
    ]);
    expect(message.content).not.toContain("MEDIA:");
    expect(message.content).toContain("`python3 /workspace/salida/reporte.pdf`");
    expect(message.content).toContain("/workspace/salida/otro.pdf");
    const pdf = await t.http.get(`/api/bots/finanzas/attachments?path=${encodeURIComponent("workspace/salida/reporte.pdf")}`).set(auth);
    expect(pdf.status).toBe(200);
    expect((await t.http.get(`/api/bots/finanzas/attachments?path=auth.json`).set(auth)).status).toBe(400);
  });

  it("lists what the bot delivered and its notes, newest first, ready to download", async () => {
    await setup();
    const workspace = join(t.hermes.profileDir("finanzas"), "workspace");
    mkdirSync(join(workspace, "salida"), { recursive: true });
    mkdirSync(join(workspace, "notas"), { recursive: true });
    writeFileSync(join(workspace, "salida", "reporte.pdf"), "%PDF");
    writeFileSync(join(workspace, "notas", "pendientes.md"), "- algo");
    writeFileSync(join(workspace, "scratch.py"), "print(1)");

    const files = (await t.api.get("/api/bots/finanzas/files")).body as { path: string; kind: string }[];

    expect(files.map((f) => f.path).sort()).toEqual(["workspace/notas/pendientes.md", "workspace/salida/reporte.pdf"]);
    expect(files.every((f) => f.kind === "file")).toBe(true);
  });
});

describe("Always-allowed commands", () => {
  it("lists what Iván allowed forever and lets him take it back", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec());
    const config = join(t.hermes.profileDir("finanzas"), "config.yaml");
    writeFileSync(config, readFileSync(config, "utf8") + "command_allowlist:\n  - script execution via -e/-c flag\n  - recursive delete\n");

    expect((await t.api.get("/api/bots/finanzas/allowlist")).body).toEqual(["script execution via -e/-c flag", "recursive delete"]);
    const left = await t.api.delete(`/api/bots/finanzas/allowlist?pattern=${encodeURIComponent("recursive delete")}`);
    expect(left.body).toEqual(["script execution via -e/-c flag"]);
    expect(readFileSync(config, "utf8")).not.toContain("recursive delete");
  });
});
