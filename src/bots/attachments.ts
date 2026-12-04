import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { z } from "zod";

/**
 * Attachments in a bot's chat. Images go to Hermes as native vision parts; Hermes stores them under the profile's
 * cache/documents and leaves an "[Image attached at: <path>]" hint in the transcript. Its session API refuses other
 * files, so Mack stores those next to them and hands the bot the path, which it reads with its own tools.
 */

const VISION_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const MAX_ATTACHMENTS = 8;
/** Base64 grows payloads by a third; main.ts sizes the JSON body limit to fit this. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export const AttachmentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.string().max(200).default("application/octet-stream"),
  /** Base64 without the data: prefix. */
  data: z.string().min(1).max(Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4),
});
export type AttachmentInput = z.output<typeof AttachmentSchema>;

export interface Attachment {
  kind: "image" | "file";
  name: string;
  /** Relative to the profile dir, inside one of SHAREABLE_ROOTS; what the attachment download endpoint takes. */
  path: string;
}

/** Where a bot's files may be served from: its workspace and Hermes' caches. Never its .env, auth or tokens. */
const SHAREABLE_ROOTS = ["workspace", "cache", "images"];

type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

const IMAGE_HINT = /\[Image attached at: ([^\n]+)\]/g;
const FILE_HINT = /\[Archivo adjunto: ([^\n]+)\]/g;
/** Hermes may label an image ("[screenshot]") on its own line after the hints. */
const TRAILING_LABEL = /(\n\[[a-z][a-z _-]*\])+\s*$/;
const NO_TEXT = "Te adjunto esto.";

const documentsDir = (profileDir: string) => join(profileDir, "cache", "documents");

/** Keeps the name readable but unable to climb out of its folder. */
const safeName = (name: string) => basename(name).replace(/[\u0000-\u001f/\\:]/g, "_").slice(0, 120) || "archivo";

/** The `message` Hermes' session chat takes: plain text, or text plus image parts when there are images. */
export function buildTurn(profileDir: string, text: string, attachments: AttachmentInput[]): string | ContentPart[] {
  const images = attachments.filter((a) => VISION_TYPES.has(a.type));
  const files = attachments.filter((a) => !VISION_TYPES.has(a.type));

  const fileHints = files.map((file) => {
    const dir = join(documentsDir(profileDir), "mack-uploads", randomUUID());
    mkdirSync(dir, { recursive: true });
    const path = join(dir, safeName(file.name));
    writeFileSync(path, Buffer.from(file.data, "base64"));
    return `[Archivo adjunto: ${path}]`;
  });

  const body = [text.trim() || (attachments.length ? NO_TEXT : ""), fileHints.join("\n")].filter(Boolean).join("\n\n");
  if (!images.length) return body;
  return [{ type: "text", text: body }, ...images.map((i): ContentPart => ({ type: "image_url", image_url: { url: `data:${i.type};base64,${i.data}` } }))];
}

/** Splits the hints back out of a stored user message, so the chat shows the text and the attachments separately. */
export function extractAttachments(profileDir: string, content: string): { content: string; attachments: Attachment[] } {
  const attachments: Attachment[] = [];
  const collect = (kind: Attachment["kind"]) => (_: string, path: string) => {
    const rel = shareablePath(profileDir, path.trim());
    if (rel) attachments.push({ kind, name: kind === "file" ? basename(rel) : "imagen", path: rel });
    return "";
  };
  const text = content.replace(FILE_HINT, collect("file")).replace(IMAGE_HINT, collect("image")).replace(TRAILING_LABEL, "").trim();
  return { content: text === NO_TEXT && attachments.length ? "" : text, attachments };
}

/** The path relative to the profile dir when it sits inside a shareable root, else null. */
function shareablePath(profileDir: string, absolute: string): string | null {
  const rel = relative(resolve(profileDir), resolve(absolute));
  const [root] = rel.split(sep);
  return !rel.startsWith("..") && SHAREABLE_ROOTS.includes(root) && rel !== root ? rel : null;
}

/**
 * Whether an existing file really lives in a shareable root. Bots write their own workspace, so a symlink there
 * could point at the profile's .env or anywhere on the Mac: the check runs on the resolved target.
 */
function realShareable(profileDir: string, absolute: string): boolean {
  try {
    return shareablePath(realpathSync(profileDir), realpathSync(absolute)) !== null;
  } catch {
    return false;
  }
}

/** Absolute path of an attachment, refusing anything outside the profile's shareable roots. */
export function resolveAttachment(profileDir: string, path: string): string {
  const absolute = resolve(profileDir, path);
  if (!shareablePath(profileDir, absolute)) throw new BadRequestException("Adjunto inválido");
  if (!existsSync(absolute)) throw new NotFoundException("Ese adjunto ya no existe");
  if (!realShareable(profileDir, absolute)) throw new BadRequestException("Adjunto inválido");
  return absolute;
}

/** Hermes Deliverable Mode's extension list (website/docs/user-guide/features/deliverable-mode.md), source code excluded. */
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);
const FILE_EXT = new Set([
  "pdf", "docx", "doc", "odt", "rtf", "txt", "md", "epub", "xlsx", "xls", "ods", "csv", "tsv", "json", "xml", "yaml", "yml",
  "pptx", "ppt", "odp", "key", "zip", "tar", "gz", "tgz", "html", "htm", "mp4", "mov", "webm", "mp3", "wav", "ogg", "m4a",
]);
export const attachmentKind = (name: string): Attachment["kind"] => (IMAGE_EXT.has(name.split(".").pop()?.toLowerCase() ?? "") ? "image" : "file");

const DELIVERABLE_PATH = /(?:MEDIA:\s*)?((?:~|\/)[^\s`'"<>()\[\]]+\.([A-Za-z0-9]{2,5}))(?![\w/])/g;
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;

/**
 * The files a bot's reply points at, as attachments. Hermes' messaging gateways lift file paths out of replies and
 * upload them (Deliverable Mode), but its API server, which Mack uses, leaves them as text. Paths inside the bot's
 * container map to the profile: /workspace is mounted from <profile>/workspace and /root/.hermes from <profile>.
 * Paths inside code are left alone, so commands and examples stay intact.
 */
export function extractDeliverables(profileDir: string, home: string, content: string): { content: string; attachments: Attachment[] } {
  const toHost = (path: string) => {
    if (path.startsWith("/workspace/")) return join(profileDir, path);
    if (path.startsWith("/root/.hermes/")) return join(profileDir, path.slice("/root/.hermes/".length));
    if (path.startsWith("~/")) return join(home, path.slice(2));
    return path;
  };
  const attachments: Attachment[] = [];
  const seen = new Set<string>();
  const lift = (text: string) =>
    text.replace(DELIVERABLE_PATH, (match, path: string, ext: string) => {
      const kind = IMAGE_EXT.has(ext.toLowerCase()) ? "image" : FILE_EXT.has(ext.toLowerCase()) ? "file" : null;
      const host = toHost(path);
      const rel = kind && shareablePath(profileDir, host);
      if (!kind || !rel || !existsSync(host) || !realShareable(profileDir, host)) return match;
      if (!seen.has(rel)) attachments.push({ kind, name: basename(rel), path: rel });
      seen.add(rel);
      return "";
    });
  let out = "";
  let last = 0;
  for (const code of content.matchAll(CODE)) {
    out += lift(content.slice(last, code.index)) + code[0];
    last = code.index! + code[0].length;
  }
  out += lift(content.slice(last));
  return { content: attachments.length ? out.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim() : content, attachments };
}
