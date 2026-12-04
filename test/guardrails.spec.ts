import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DsaService } from "../src/dsa/dsa.service.js";
import { DENIED_COMMANDS, REVIEW_POLICY, SANDBOX_POLICY } from "../src/dsa/guardrails.js";
import { GatewayReloader } from "../src/hermes/gateway-reloader.js";
import { createTestApp, dsaSpec } from "./helpers.js";

type TestApp = Awaited<ReturnType<typeof createTestApp>>;

describe("Guardrails: auto-review and each bot's computer", () => {
  let t: TestApp;
  afterEach(() => t?.app.close());

  const profileConfig = (name: string) => parse(readFileSync(join(t.hermes.profileDir(name), "config.yaml"), "utf8"));

  it("gives a new DSA the cheap reviewer, the hard blocks and its own container with only its workspace mounted", async () => {
    t = await createTestApp();
    expect((await t.api.post("/api/agents", dsaSpec({ name: "dev" }))).status).toBe(201);

    const config = profileConfig("dev");
    expect(config.approvals).toEqual({ mode: "smart", smart_policy: REVIEW_POLICY + SANDBOX_POLICY, deny: DENIED_COMMANDS, timeout: 900 });
    expect(config.auxiliary.approval.model).toBe("cheap-model");
    expect(config.terminal).toMatchObject({
      backend: "docker",
      docker_image: "sandbox:test",
      container_persistent: true,
      container_memory: 1024,
      docker_volumes: [`${join(t.hermes.profileDir("dev"), "workspace")}:/workspace`],
      docker_extra_args: ["--runtime=runsc-test"],
      cwd: "/workspace",
    });
    expect(config.bot_desktop).toMatchObject({ placement: "terminal" });
    expect(config.platform_toolsets.api_server).toContain("computer_use");
    expect(config.tools.tool_search.defer).not.toContain("computer_use");
    expect(config.delegation).toEqual({ model: "helper-model" });
    expect(config.browser.headed).toBe(true);
    expect((await t.api.get("/api/agents")).body.find((a: { name: string }) => a.name === "dev").computer).toBe("sandbox");
  });

  it("keeps a DSA on the Mac when its spec asks for it, still under review", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec({ name: "dev", computer: "mac" }));
    const config = profileConfig("dev");
    expect(config.terminal.backend).toBe("local");
    expect(config.browser.headed).toBe(false);
    expect(config.approvals.smart_policy).toBe(REVIEW_POLICY);
    expect(config.platform_toolsets?.api_server ?? []).not.toContain("computer_use");
    expect(config.tools.tool_search.defer).toContain("computer_use");
    expect(config.approvals.mode).toBe("smart");
  });

  it("moves a bot to the Mac and back, reloading Hermes once per change", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec({ name: "dev" }));

    expect((await t.api.patch("/api/bots/dev", { computer: "mac" })).body.computer).toBe("mac");
    expect(profileConfig("dev").terminal.backend).toBe("local");
    expect(profileConfig("dev").platform_toolsets.api_server).not.toContain("computer_use");
    await t.get<GatewayReloader>(GatewayReloader).flush();
    expect(t.hermes.gatewayRestarts).toBe(1);

    await t.api.patch("/api/bots/dev", { computer: "mac" });
    await t.get<GatewayReloader>(GatewayReloader).flush();
    expect(t.hermes.gatewayRestarts).toBe(1);
  });

  it("brings profiles written before guardrails existed up to date on boot", async () => {
    t = await createTestApp();
    await t.api.post("/api/agents", dsaSpec({ name: "dev" }));
    writeFileSync(join(t.hermes.profileDir("dev"), "config.yaml"), "model:\n  provider: anthropic\n  default: m\n");

    expect(await t.get<DsaService>(DsaService).syncGuardrails()).toEqual(["dev"]);
    expect(profileConfig("dev")).toMatchObject({ approvals: { mode: "smart" }, terminal: { backend: "docker" }, model: { default: "m" } });
    expect(await t.get<DsaService>(DsaService).syncGuardrails()).toEqual([]);
  });

  it("waits for Hermes to be idle instead of interrupting live turns", async () => {
    t = await createTestApp();
    const reloader = t.get<GatewayReloader>(GatewayReloader);
    let busy = true;
    const restart = t.hermes.restartGateway.bind(t.hermes);
    t.hermes.restartGateway = async () => {
      if (busy) throw new Error("Live work: 1 turn running");
      await restart();
    };

    reloader.schedule("prueba");
    expect(await reloader.flush()).toBe(false);
    expect(reloader.pending).toEqual(["prueba"]);

    busy = false;
    expect(await reloader.flush()).toBe(true);
    expect(reloader.pending).toEqual([]);
    expect(t.hermes.gatewayRestarts).toBe(1);
  });
});
