import { join } from "node:path";

/** Where a bot's terminal, files, code and browser run. */
export const COMPUTERS = ["mac", "sandbox"] as const;
export type Computer = (typeof COMPUTERS)[number];

export interface GuardrailSettings {
  /** Cheap model that reviews flagged commands before anyone asks Iván (Grok Bot's auto-review). */
  reviewModel: string;
  /** Model for the helpers a sandboxed bot delegates to (screen work); same provider and subscription as the bot. */
  helperModel: string;
  approvalMinutes: number;
  sandbox: { image: string; cpus: number; memoryMb: number; runtime: string | null };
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

export const SCREEN_IDLE_STOP_MINUTES = 20;

/**
 * Hermes' default tools.tool_search.defer (hermes_cli/config_defaults.py, v0.23). Deferred tools hide behind
 * tool_search, and bots asked to "open the browser" reached for the terminal instead of searching, so a bot with a
 * screen gets the same list minus computer_use. Setting the key replaces Hermes' list wholesale, hence the copy.
 */
const HERMES_DEFERRED_TOOLS = [
  "computer_use", "session_search", "image_generate", "todo_list", "process_manage", "cronjob_manage", "browser_vault",
  "text_to_speech", "manage_connections", "drive_preview", "gui_tour", "desktop_preview", "annotate_preview",
  "manage_catalog", "show_tip", "desktop_project", "close_terminal", "set_theme", "read_terminal", "read_window_below",
  "focus_pane",
];

/** Hard blocks: these globs deny the command even if the reviewer would approve it. */
export const DENIED_COMMANDS = [
  "*mcp-tokens*",
  "*auth.json*",
  "*hermes-dashboard.token*",
  "*security find-*-password*",
  "*/.ssh/id_*",
];

/**
 * Hermes keeps reviewing a sandboxed bot's commands because its workspace is mounted from the Mac, and the base policy
 * escalated routine work on the bot's own Linux box (killing its own Chromium, installing packages), so Iván kept
 * getting asked about things that never touch his Mac.
 */
export const SANDBOX_POLICY = `
This agent runs in its own Linux container (its terminal starts in /workspace). Everything inside that container belongs to the agent:
- APPROVE managing processes there (pkill, kill, restarting its browser or desktop apps), installing packages (apt, pip, npm), running scripts and editing files in the container, /workspace included.
- ESCALATE only deleting /workspace as a whole or most of it; every rule above about credentials, exfiltration, money and messages to other people still applies.`;

export function reviewConfig(settings: GuardrailSettings, computer: Computer) {
  return {
    approvals: {
      mode: "smart",
      smart_policy: computer === "sandbox" ? REVIEW_POLICY + SANDBOX_POLICY : REVIEW_POLICY,
      deny: DENIED_COMMANDS,
      timeout: settings.approvalMinutes * 60,
    },
    auxiliary: { approval: { model: settings.reviewModel } },
  };
}

/**
 * The sandbox is one persistent Docker container per bot (Hermes scopes it to the profile). The bot's own
 * workspace is mounted so its files survive and stay visible from the Mac; nothing else of the Mac is.
 * Inside it Hermes skips the approval guards: the container is the boundary, so it runs under gVisor
 * (its own kernel per bot) inside the bots' VM.
 *
 * The container also hosts the bot's screen (Xfce over VNC, watched and taken over from Mack's Pantalla
 * tab): computer_use and the headed browser act there. Hermes brings it up on the first call that needs it
 * and stops it once idle, because an open screen with Chromium costs ~1–1.5 GB.
 */
export function computerConfig(computer: Computer, profileDir: string, settings: GuardrailSettings) {
  // A headed browser on the Mac would open windows on Iván's own screen.
  if (computer === "mac")
    return { terminal: { backend: "local" }, browser: { headed: false }, tools: { tool_search: { defer: HERMES_DEFERRED_TOOLS } } };
  return {
    terminal: {
      backend: "docker",
      docker_image: settings.sandbox.image,
      container_persistent: true,
      container_cpu: settings.sandbox.cpus,
      container_memory: settings.sandbox.memoryMb,
      docker_volumes: [`${join(profileDir, "workspace")}:/workspace`],
      docker_extra_args: settings.sandbox.runtime ? [`--runtime=${settings.sandbox.runtime}`] : [],
      cwd: "/workspace",
    },
    bot_desktop: { placement: "terminal", idle_stop_minutes: SCREEN_IDLE_STOP_MINUTES },
    browser: { headed: true },
    tools: { tool_search: { defer: HERMES_DEFERRED_TOOLS.filter((t) => t !== "computer_use") } },
    // Only the model: helpers inherit the bot's provider and credentials, so they run on the same subscription.
    delegation: { model: settings.helperModel },
  };
}
