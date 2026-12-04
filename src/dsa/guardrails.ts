import { join } from "node:path";

/** Where a bot's terminal, files, code and browser run. */
export const COMPUTERS = ["mac", "sandbox"] as const;
export type Computer = (typeof COMPUTERS)[number];

export interface GuardrailSettings {
  /** Cheap model that reviews flagged commands before anyone asks Iván (Grok Bot's auto-review). */
  reviewModel: string;
  sandbox: { image: string; cpus: number; memoryMb: number };
}

/**
 * Rules appended to Hermes' smart-approval guardian. It only sees commands Hermes already flagged as
 * dangerous, so the policy is about which of those a bot may run unattended for Iván.
 */
export const REVIEW_POLICY = `Context: this agent is one of Iván's personal assistant bots running on his Mac (Mack). Iván is often not watching; ESCALATE means "ask Iván", so use it only when his judgment is really needed.
- APPROVE ordinary work: scripts and code the agent wrote, package installs, git without force-push, builds, reading or writing files inside its own Hermes profile, workspace, /tmp or a project it was asked to work on, HTTP GET requests.
- DENY anything that reads, prints, copies or uploads credentials or secrets: OAuth tokens (mcp-tokens), auth.json, .env files, API keys, ~/.ssh, the macOS keychain (security find-*-password), browser cookie or password stores, MACK_TOKEN.
- DENY sending local files, environment variables or command output to a host that the task did not name (curl -d @file, nc, scp, rsync to remote, pastebins).
- ESCALATE payments, purchases, bookings, transfers or anything that spends money.
- ESCALATE sending messages, emails, posts or calendar invites to other people.
- ESCALATE deleting or overwriting files outside the agent's own profile, workspace and /tmp; git push --force; changes to ~/.hermes, ~/.mack or the Mack repository; launchctl, sudo, system settings, killing processes it did not start.`;

/** Hard blocks: these globs deny the command even if the reviewer would approve it. */
export const DENIED_COMMANDS = [
  "*mcp-tokens*",
  "*auth.json*",
  "*hermes-dashboard.token*",
  "*security find-*-password*",
  "*/.ssh/id_*",
];

export function reviewConfig(settings: GuardrailSettings) {
  return {
    approvals: { mode: "smart", smart_policy: REVIEW_POLICY, deny: DENIED_COMMANDS },
    auxiliary: { approval: { model: settings.reviewModel } },
  };
}

/**
 * The sandbox is one persistent Docker container per bot (Hermes scopes it to the profile). The bot's own
 * workspace is mounted so its files survive and stay visible from the Mac; nothing else of the Mac is.
 * Inside it Hermes skips the approval guards: the container is the boundary.
 */
export function computerConfig(computer: Computer, profileDir: string, settings: GuardrailSettings) {
  if (computer === "mac") return { terminal: { backend: "local" } };
  return {
    terminal: {
      backend: "docker",
      docker_image: settings.sandbox.image,
      container_persistent: true,
      container_cpu: settings.sandbox.cpus,
      container_memory: settings.sandbox.memoryMb,
      docker_volumes: [`${join(profileDir, "workspace")}:/workspace`],
      cwd: "/workspace",
    },
  };
}
