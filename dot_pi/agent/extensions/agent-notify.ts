import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";

type Block = { type?: string; text?: string };
type Message = { role?: string; content?: Block[]; stopReason?: string };

const MIN_MS = Number.parseInt(process.env.PI_NOTIFY_MIN_MS ?? "3000", 10) || 0;
const SOUND = process.env.PI_NOTIFY_SOUND ?? "Glass";

const PROMPT_LABELS: Record<string, string> = {
  select: "Choix requis",
  confirm: "Confirmation requise",
  input: "Saisie requise",
  editor: "Saisie requise",
  custom: "Interaction requise",
};

function lastAssistant(messages: Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === "assistant" && Array.isArray(message.content)) return message;
  }
  return undefined;
}

function preview(message: Message | undefined): string {
  const text = (message?.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n");
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

let hostTty: string | null = null;

function findHostTty(): string | undefined {
  if (hostTty !== null) return hostTty || undefined;
  let pid = process.pid;
  let tty = "";
  for (let i = 0; i < 32 && pid > 1; i++) {
    const line = execFileSync("ps", ["-o", "ppid=,tty=", "-p", String(pid)], { encoding: "utf8" }).trim();
    const match = /^(\d+)\s+(\S+)$/.exec(line);
    if (!match) break;
    if (match[2] !== "??" && match[2] !== "?") tty = `/dev/${match[2]}`;
    pid = Number(match[1]);
  }
  hostTty = tty;
  return tty || undefined;
}

function plainText(text: string): string {
  return text.replace(/[\x00-\x1f\x7f]/g, "");
}

function notifyGhostty(title: string, body: string): boolean {
  if (process.env.TMUX ?? process.env.STY) return false;
  let tty: string | undefined;
  try {
    tty = findHostTty();
  } catch {
    return false;
  }
  if (!tty) return false;
  try {
    const safeTitle = plainText(title).replace(/;/g, ",");
    writeFileSync(tty, `\x1b]777;notify;${safeTitle};${plainText(body)}\x07`);
    return true;
  } catch {
    return false;
  }
}

function notifyMac(title: string, body: string): void {
  if (process.env.TERM_PROGRAM === "ghostty" && notifyGhostty(title, body)) return;
  execFile(
    "osascript",
    [
      "-e",
      "on run argv",
      "-e",
      `display notification (item 2 of argv) with title (item 1 of argv) sound name "${SOUND}"`,
      "-e",
      "end run",
      "--",
      title,
      body,
    ],
    () => {},
  );
}

function notifyLinux(title: string, body: string): void {
  const display = process.env.DISPLAY ?? ":0";
  const env = { ...process.env, DISPLAY: display };
  execFile("herbe", [title, body], { env }, () => {});
  execFile("paplay", ["/usr/share/sounds/freedesktop/stereo/message.oga"], { env }, () => {});
}

function send(title: string, body: string): void {
  if (process.platform === "darwin") notifyMac(title, body);
  else notifyLinux(title, body);
}

function titleFor(cwd: string): string {
  const folder = basename(cwd);
  return folder ? `pi - ${folder}` : "pi";
}

export default function (pi: ExtensionAPI) {
  let startedAt: number | null = null;
  let lastMessage: Message | undefined;

  pi.on("agent_start", async () => {
    startedAt ??= Date.now();
  });

  pi.on("agent_end", async (event) => {
    lastMessage = lastAssistant((event.messages ?? []) as unknown as Message[]);
  });

  pi.on("agent_settled", async (event, ctx) => {
    const began = startedAt;
    const message = lastMessage;
    startedAt = null;
    lastMessage = undefined;

    if (!ctx.hasUI) return;
    if (event.aborted || message?.stopReason === "aborted") return;
    if (began !== null && Date.now() - began < MIN_MS) return;

    const failed = message?.stopReason === "error";
    const body = failed ? `❌ ${preview(message) || "Erreur"}` : preview(message) || "✅ Terminé";
    send(titleFor(ctx.cwd), body);
  });

  pi.on("ui_prompt_start", async (event, ctx) => {
    if (!ctx.hasUI) return;
    const what = event.title?.trim() || PROMPT_LABELS[event.kind] || "Action requise";
    send(titleFor(ctx.cwd), `⏳ ${what}`);
  });
}
