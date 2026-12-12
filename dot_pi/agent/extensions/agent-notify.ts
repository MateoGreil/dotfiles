import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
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

function notifyMac(title: string, body: string): void {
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
