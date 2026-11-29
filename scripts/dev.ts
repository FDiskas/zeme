// Cross-platform dev runner: starts server + web in parallel.
// - Ctrl+C reliably tears down both process trees (Bun's --filter / `&` leave orphans on Windows).
// - Restarts the server when packages/shared changes: `bun --watch` only watches files inside
//   apps/server (its cwd), and the server must keep that cwd because it resolves paths via process.cwd().
import { spawn, type Subprocess } from "bun";
import { watch } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const isWindows = process.platform === "win32";

type App = { name: string; cwd: string; color: string; restartOn?: string[] };

const apps: App[] = [
  {
    name: "server",
    cwd: path.join(root, "apps/server"),
    color: "\x1b[36m",
    restartOn: [path.join(root, "packages/shared/src")],
  },
  { name: "web", cwd: path.join(root, "apps/web"), color: "\x1b[35m" },
];

const running = new Map<string, Subprocess>();
const restarting = new Set<string>();
let shuttingDown = false;

async function pipeWithPrefix(stream: ReadableStream<Uint8Array>, prefix: string, out: NodeJS.WriteStream) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) out.write(`${prefix}${line}\n`);
  }
  if (buffer) out.write(`${prefix}${buffer}\n`);
}

function killTree(child: Subprocess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows) {
    Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

function shutdown(code: number) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of running.values()) killTree(child);
  process.exit(code);
}

function start(app: App) {
  const prefix = `${app.color}[${app.name}]\x1b[0m `;
  const child = spawn(["bun", "run", "dev"], {
    cwd: app.cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, FORCE_COLOR: "1", NO_COLOR: undefined },
  });
  running.set(app.name, child);
  void pipeWithPrefix(child.stdout, prefix, process.stdout);
  void pipeWithPrefix(child.stderr, prefix, process.stderr);
  void child.exited.then((code) => {
    if (shuttingDown || restarting.has(app.name)) return;
    console.error(`${prefix}exited with code ${code}, stopping the rest...`);
    shutdown(code ?? 1);
  });
}

async function restart(app: App, reason: string) {
  const child = running.get(app.name);
  if (!child || shuttingDown || restarting.has(app.name)) return;
  restarting.add(app.name);
  console.log(`${app.color}[${app.name}]\x1b[0m ${reason} changed, restarting...`);
  killTree(child);
  await child.exited;
  restarting.delete(app.name);
  if (!shuttingDown) start(app);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0));

for (const app of apps) {
  start(app);
  for (const dir of app.restartOn ?? []) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    watch(dir, { recursive: true }, (_event, file) => {
      clearTimeout(timer);
      timer = setTimeout(() => void restart(app, path.relative(root, path.join(dir, String(file)))), 150);
    });
  }
}
