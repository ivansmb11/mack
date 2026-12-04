import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dockerSandboxes } from "../src/dsa/sandboxes.js";

/** A docker CLI stand-in that answers like the real one: `ps` has no mount paths, only `inspect` does. */
function fakeDocker(containers: Record<string, string[]>) {
  const dir = mkdtempSync(join(tmpdir(), "mack-docker-"));
  const log = join(dir, "calls.log");
  const inspect = Object.entries(containers)
    .map(([id, sources]) => `${id} ${sources.map((s) => `${s} `).join("")}`)
    .join("\\n");
  const bin = join(dir, "docker");
  writeFileSync(
    bin,
    `#!/bin/sh
echo "$@" >> "${log}"
case "$1" in
  ps) printf '${Object.keys(containers).join("\\n")}\\n' ;;
  inspect) printf '${inspect}\\n' ;;
  rm) ;;
esac
`,
  );
  chmodSync(bin, 0o755);
  return { bin, removed: () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("rm ")) };
}

describe("Bot sandboxes", () => {
  const profiles = mkdtempSync(join(tmpdir(), "mack-profiles-"));
  mkdirSync(join(profiles, "vuelos"));

  it("removes only the containers of profiles that no longer exist", async () => {
    const docker = fakeDocker({
      live: [join(profiles, "vuelos", "workspace"), join(profiles, "vuelos", "sandboxes", "home")],
      orphan: [join(profiles, "eval-abc123-vuelos", "workspace")],
      other: ["/Users/ivan/repos/app"],
    });

    expect(await dockerSandboxes(docker.bin).prune(profiles)).toBe(1);
    expect(docker.removed()).toEqual(["rm -f orphan"]);
  });

  it("removes a profile's container by the paths it mounts, not by a prefix of another profile's name", async () => {
    const docker = fakeDocker({ a: [join(profiles, "vuelos", "workspace")], b: [join(profiles, "vuelos-2", "workspace")] });

    expect(await dockerSandboxes(docker.bin).remove(join(profiles, "vuelos"))).toBe(1);
    expect(docker.removed()).toEqual(["rm -f a"]);
  });
});
