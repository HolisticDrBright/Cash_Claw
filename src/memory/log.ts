import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "../config.js";

function getLogPath(date?: Date): string {
  const d = date ?? new Date();
  const dateStr = d.toISOString().slice(0, 10);
  return path.join(getConfigDir(), "logs", `${dateStr}.md`);
}

function ensureLogDir(): void {
  const dir = path.join(getConfigDir(), "logs");
  fs.mkdirSync(dir, { recursive: true });
}

export function appendLog(message: string): void {
  ensureLogDir();
  const p = getLogPath();
  const time = new Date().toLocaleTimeString();

  if (!fs.existsSync(p)) {
    const header = `# Activity Log — ${new Date().toISOString().slice(0, 10)}\n\n`;
    fs.writeFileSync(p, header);
  }

  fs.appendFileSync(p, `- **${time}** ${message}\n`);
}

export function readTodayLog(): string {
  const p = getLogPath();
  if (!fs.existsSync(p)) return "No activity logged today.";
  return fs.readFileSync(p, "utf-8");
}

export function readLog(date: Date): string {
  const p = getLogPath(date);
  if (!fs.existsSync(p)) return "";
  return fs.readFileSync(p, "utf-8");
}
