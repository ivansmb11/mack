import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Hermes' own in-sandbox relay (tools/bot_desktop/sandbox_host.py): stdio ⇄ Xvnc's unix socket. */
const RELAY = `import os,socket,sys,threading
s=socket.socket(socket.AF_UNIX);s.connect(sys.argv[1])
def up():
  while True:
    d=os.read(0,65536)
    if not d: break
    s.sendall(d)
  s.shutdown(socket.SHUT_WR)
threading.Thread(target=up,daemon=True).start()
while True:
  d=s.recv(65536)
  if not d: break
  os.write(1,d)
`;

/** The desktop stack in hermes-sandbox runs as this uid-1000 user; Xvnc's socket is 0600 to it. */
const DESKTOP_USER = "pn";
const LEASE_REFRESH_MS = 250;

interface SandboxMarker {
  container: string;
  dir: string;
  docker?: string;
}

/** Opens a byte stream to a bot's Xvnc, or null when its screen is not up. */
export type RfbConnector = (profileDir: string) => ChildProcess | null;

/**
 * Hermes' dashboard has its own RFB bridge, but it only finds sandboxes created in its own process, and here the
 * gateway (a separate process) owns them. So Mack relays through `docker exec`, reading where the screen lives from
 * the marker Hermes writes when it starts one.
 */
export const dockerRfbConnector: RfbConnector = (profileDir) => {
  const markerPath = join(profileDir, "bot-desktop", "sandbox.json");
  if (!existsSync(markerPath)) return null;
  const marker = JSON.parse(readFileSync(markerPath, "utf8")) as SandboxMarker;
  return spawn(marker.docker ?? "docker", ["exec", "-i", "-u", DESKTOP_USER, marker.container, "python3", "-c", RELAY, `${marker.dir}/rfb.sock`], {
    stdio: ["pipe", "pipe", "ignore"],
  });
};

/**
 * Whether Iván holds this bot's screen, from the lease file Hermes' tools obey. Mack is the only human viewer, so
 * "a human holds it" means Iván does. Re-read at most every 250 ms, as Hermes' bridge does; unreadable fails closed
 * for input, which here means Iván's keys are dropped until the lease is readable again.
 */
export function leaseWatcher(profileDir: string): () => boolean {
  const path = join(profileDir, "bot-desktop", "lease.json");
  let human = false;
  let readAt = 0;
  return () => {
    const now = Date.now();
    if (now - readAt < LEASE_REFRESH_MS) return human;
    readAt = now;
    try {
      human = existsSync(path) && (JSON.parse(readFileSync(path, "utf8")) as { holder?: string }).holder === "human";
    } catch {
      human = false;
    }
    return human;
  };
}
