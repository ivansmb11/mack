import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
/** A wedged Docker daemon must not hang deletes and the janitor forever. */
const DOCKER_TIMEOUT_MS = 60_000;
const run = (bin: string, args: string[]) => exec(bin, args, { timeout: DOCKER_TIMEOUT_MS });

/** The bots' own containers (one per profile on the sandbox computer), outside Hermes' lifecycle for deleted profiles. */
export interface Sandboxes {
  /** Removes every container that mounts something from this profile; resolves with how many it removed. */
  remove(profileDir: string): Promise<number>;
  /** Removes containers whose profile no longer exists under this directory. */
  prune(profilesDir: string): Promise<number>;
}

export const SANDBOXES = Symbol("SANDBOXES");

/**
 * Hermes leaves a deleted profile's container running, and can even start it again while it closes that profile's
 * sessions, so Mack removes containers by the profile paths they mount rather than trusting one cleanup to stick.
 */
export function dockerSandboxes(dockerBin: string): Sandboxes {
  const mountsByContainer = async () => {
    const { stdout: ids } = await run(dockerBin, ["ps", "-aq"]);
    if (!ids.trim()) return [];
    // `docker ps` only lists mount names; the host paths are in `inspect`.
    const { stdout } = await run(dockerBin, ["inspect", "--format", "{{.Id}} {{range .Mounts}}{{.Source}} {{end}}", ...ids.split("\n").filter(Boolean)]);
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [id, ...sources] = line.trim().split(" ");
        return { id, sources };
      });
  };
  const removeAll = async (ids: string[]) => {
    if (ids.length) await run(dockerBin, ["rm", "-f", ...ids]);
    return ids.length;
  };
  return {
    async remove(profileDir) {
      const containers = await mountsByContainer();
      return removeAll(containers.filter((c) => c.sources.some((s) => s === profileDir || s.startsWith(`${profileDir}${sep}`))).map((c) => c.id));
    },
    async prune(profilesDir) {
      const profileOf = (source: string) => {
        const rel = relative(profilesDir, source);
        return rel && !rel.startsWith("..") ? rel.split(sep)[0] : null;
      };
      const containers = await mountsByContainer();
      return removeAll(
        containers
          .filter((c) => c.sources.map(profileOf).some((name) => name !== null && !existsSync(join(profilesDir, name))))
          .map((c) => c.id),
      );
    },
  };
}

export const noSandboxes: Sandboxes = { remove: async () => 0, prune: async () => 0 };
