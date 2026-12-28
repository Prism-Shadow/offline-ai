import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { totalmem, freemem, cpus } from "node:os";
import { join, dirname, basename } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  stat,
  mkdir,
  statfs,
  readFile,
  writeFile,
  rename,
  rm,
  mkdtemp,
  lstat,
  readdir,
  readlink,
} from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { modelId, plan, sizes, valid, runtime, weights, build } from "./catalog.js";
import { download, failure, probe, type Transport } from "./transfer.js";
import type { Options, Snapshot, Directory } from "./contract.js";

const exec = promisify(execFile);
const win = process.platform === "win32";
const MiB = 1024 * 1024;
const host = "127.0.0.1";
const serverName = win ? "llama-server.exe" : "llama-server";
const quiet = { windowsHide: true, timeout: 4000 };
const executable = (name: string) =>
  win ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", name + ".exe") : name;
type Prefs = Pick<Snapshot, "options" | "paths"> & { port: number; enabled: boolean };

async function localCredential(path: string) {
  try {
    await writeFile(path, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const info = await lstat(path);
  if (!info.isFile() || info.size !== 65) throw new Error("CONFIG");
  const key = (await readFile(path, "utf8")).trim();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("CONFIG");
  return key;
}

async function gpu() {
  if (!win) return;
  try {
    const { stdout } = await exec(
      "nvidia-smi.exe",
      ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"],
      quiet,
    );
    const [name, total, free] = stdout.split(/\r?\n/)[0]!.split(/,\s*/);
    if (name && total && free)
      return { device: name, gpuMemory: Number(total) * MiB, freeGpu: Number(free) * MiB };
  } catch {
    /* CPU remains available. */
  }
}
async function footprint(pid: number) {
  try {
    if (win) {
      const { stdout } = await exec(
        executable("tasklist"),
        ["/FI", "PID eq " + pid, "/FO", "CSV", "/NH"],
        quiet,
      );
      const kb = stdout.split('","')[4]?.replace(/\D/g, "");
      return kb ? Number(kb) * 1024 : undefined;
    }
    const { stdout } = await exec("ps", ["-p", String(pid), "-o", "rss="], quiet);
    return Number(stdout.trim()) * 1024;
  } catch {
    return undefined;
  }
}

export async function choosePort(requested = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(requested, host, () => {
      const info = s.address();
      s.close(() =>
        typeof info === "object" && info ? resolve(info.port) : reject(new Error("PORT")),
      );
    });
  });
}

// Include file names, relative symlink targets and every DLL. Checking only
// llama-server would miss a replaced accelerator library or a new search hit.
export async function inventory(dir: string, signal: AbortSignal): Promise<string> {
  if (!(await lstat(dir)).isDirectory()) throw new Error("UNSAFE_PATH");
  const hash = createHash("sha256");
  for (const name of (await readdir(dir)).sort()) {
    signal.throwIfAborted();
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isFile()) {
      hash.update(JSON.stringify([name, "file", info.size]));
      for await (const data of createReadStream(path, { signal, highWaterMark: 1024 * 1024 }))
        hash.update(data);
    } else if (info.isSymbolicLink())
      hash.update(JSON.stringify([name, "link", await readlink(path)]));
    else if (info.isDirectory())
      hash.update(JSON.stringify([name, "dir", await inventory(path, signal)]));
    else throw new Error("UNSAFE_PATH");
  }
  return hash.digest("hex");
}
async function unpack(
  files: string[],
  base: string,
  signal: AbortSignal,
  record: string,
  required: number,
) {
  const server = (folder: string) => join(folder, ...(win ? [] : ["llama-" + build]), serverName);
  try {
    const saved = JSON.parse(await readFile(record, "utf8"));
    if (
      saved.base === base &&
      typeof saved.name === "string" &&
      /^runtime-[a-zA-Z0-9]{6}$/.test(saved.name)
    ) {
      const folder = join(base, saved.name);
      if ((await inventory(folder, signal)) === saved.sha && (await lstat(server(folder))).isFile())
        return server(folder);
    }
  } catch {
    signal.throwIfAborted();
  }
  const space = await statfs(base);
  if (space.bavail * space.bsize < required) throw new Error("DISK_SPACE");
  // Only the fixed, hash-checked release archives reach tar. Extract into an
  // empty directory so stray DLLs in the user-selected folder cannot be loaded.
  const folder = await mkdtemp(join(base, "runtime-"));
  try {
    for (const file of files) {
      await exec(executable("tar"), ["-xf", file, "-C", folder], {
        windowsHide: true,
        timeout: 180000,
        signal,
      });
    }
    const path = server(folder);
    if (!(await lstat(path)).isFile()) throw new Error("BAD_ARCHIVE");
    const sha = await inventory(folder, signal);
    await mkdir(dirname(record), { recursive: true });
    await writeFile(record + ".new", JSON.stringify({ base, name: basename(folder), sha }), {
      mode: 0o600,
    });
    await rename(record + ".new", record);
    return path;
  } catch (e) {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new Error("TAR");
    throw e;
  }
}

export class LocalEngine {
  state: Snapshot;
  private readonly config: string;
  private readonly defaults: Snapshot["paths"];
  private ctrl?: AbortController;
  private process?: ChildProcess;
  private busy?: Promise<void>;
  private closing?: Promise<void>;
  private port = 0;
  private restored = false;
  private lastStats = 0;
  private measuring = false;
  private constructor(
    readonly home: string,
    private transport: Transport,
    initial: Snapshot,
  ) {
    this.state = initial;
    this.config = join(home, "install.json");
    this.defaults = { ...initial.paths };
  }
  static async create(home: string, transport: Transport = fetch) {
    const card = await gpu();
    const { recommended, available } = plan(
      process.platform,
      process.arch,
      (card?.freeGpu ?? 0) / MiB,
    );
    const state: Snapshot = {
      stage: "idle",
      options: { ...recommended },
      recommended,
      available,
      sizes: { ...sizes },
      paths: { model: join(home, "models"), engine: join(home, "engines") },
      device:
        card?.device ??
        (process.platform === "darwin" ? "Apple Silicon" : (cpus()[0]?.model ?? process.arch)),
      memory: totalmem(),
      freeMemory: freemem(),
      ...card,
      total: 0,
      rate: 0,
      done: 0,
    };
    if (process.platform === "darwin") state.sizes.cpu = state.sizes.metal;
    const service = new LocalEngine(home, transport, state);
    try {
      const stored = JSON.parse(await readFile(service.config, "utf8")) as Prefs;
      if (
        !valid(stored.options, available) ||
        !Number.isInteger(stored.port) ||
        stored.port < 1024 ||
        stored.port > 65535 ||
        typeof stored.paths.model !== "string" ||
        typeof stored.paths.engine !== "string"
      )
        throw new Error("CONFIG");
      state.options = stored.options;
      state.paths = stored.paths;
      state.stage = "stopped";
      service.port = stored.port;
      service.restored = stored.enabled;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        Object.assign(state, { stage: "error", error: "CONFIG" });
    }
    return service;
  }
  /** Never start an unattended download at boot. */
  restore() {
    if (this.restored) this.start(this.state.options, undefined, true);
  }
  get active() {
    return Boolean(this.busy || this.closing);
  }
  get running() {
    return Boolean(this.process);
  }
  get pid() {
    return this.process?.pid;
  }
  reset() {
    if (!this.active && !this.process) {
      this.state.options = { ...this.state.recommended };
      this.state.paths = { ...this.defaults };
      this.state.probes = undefined;
      this.state.stage = "idle";
    }
  }
  setDirectory(key: Directory, path: string) {
    if (!this.active && !this.process) this.state.paths[key] = path;
  }
  async diagnostics(options: Options) {
    if (!valid(options, this.state.available)) throw new Error("OPTIONS");
    this.state.probes = await Promise.all(
      [runtime(process.platform, options.backend)[0]!, weights(options.quant, options.source)].map(
        (file) => probe(file, this.transport),
      ),
    );
    return this.state.probes;
  }
  snapshot() {
    const now = Date.now();
    if (!this.measuring && now - this.lastStats > 3000) {
      this.lastStats = now;
      this.measuring = true;
      const pid = this.pid;
      void Promise.all([pid ? footprint(pid) : undefined, this.state.gpuMemory ? gpu() : undefined])
        .then(([rss, card]) => {
          if (pid === this.pid) this.state.rss = rss;
          this.state.freeMemory = freemem();
          if (card) this.state.freeGpu = card.freeGpu;
        })
        .finally(() => {
          this.measuring = false;
        });
    }
    return structuredClone(this.state);
  }
  private async persist(enabled: boolean) {
    if (!this.port) return;
    const { options, paths } = this.state;
    await mkdir(this.home, { recursive: true });
    await writeFile(
      this.config + ".new",
      JSON.stringify({ options, paths, enabled, port: this.port }),
      { mode: 0o600 },
    );
    await rename(this.config + ".new", this.config);
  }
  start(options: Options, project?: string, offline = false) {
    if (!valid(options, this.state.available)) throw new Error("OPTIONS");
    if (this.active || this.process) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    const state = this.state;
    Object.assign(state, {
      options: { ...options },
      activeProject: project,
      stage: "checking",
      error: undefined,
      rate: 0,
      done: 0,
      total: 0,
      attempt: 0,
      origin: undefined,
      accessToken: undefined,
      probes: undefined,
      context: undefined,
      rss: undefined,
      file: undefined,
    });
    this.busy = this.launch(ctrl.signal, offline)
      .catch(async (e) => {
        this.process?.kill();
        this.process = undefined;
        state.origin = undefined;
        state.rate = 0;
        if (ctrl.signal.aborted) {
          state.stage = "paused";
          return;
        }
        state.stage = "error";
        state.error = failure(e);
        if (
          !offline &&
          /github.com|huggingface.co|hf-mirror|NETWORK|RANGE|DNS|HTTP|PROXY|TLS|^TIMEOUT/.test(
            state.error,
          )
        )
          void this.diagnostics(state.options).catch(() => {});
      })
      .finally(() => {
        this.busy = undefined;
        this.ctrl = undefined;
      });
  }
  async settled() {
    await this.busy;
    return this.snapshot();
  }
  pause() {
    this.ctrl?.abort();
  }
  private async terminate() {
    const child = this.process;
    this.process = undefined;
    this.state.origin = undefined;
    this.state.accessToken = undefined;
    this.state.rss = undefined;
    if (child && child.exitCode === null) {
      const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill();
      await Promise.race([gone, wait(3000, undefined, { ref: false })]);
      if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    }
  }
  stop() {
    return this.finish(true);
  }
  /** Send the termination signal before yielding on Electron's will-quit path.
   * Unlike stop(), a normal exit must not disable restore on next launch. */
  close() {
    return this.finish(false);
  }
  private finish(disable: boolean) {
    if (this.closing) return this.closing;
    this.pause();
    const ended = this.terminate();
    if (!this.busy) this.state.stage = "stopped";
    this.closing = Promise.all([ended, this.busy])
      .then(async () => {
        this.state.stage = "stopped";
        if (disable) {
          this.restored = false;
          await this.persist(false);
        }
      })
      .finally(() => {
        this.closing = undefined;
      });
    return this.closing;
  }
  private async launch(signal: AbortSignal, offline: boolean) {
    const s = this.state,
      o = s.options;
    const engineRoot = join(s.paths.engine, "penguin-" + build + "-" + o.backend);
    const items = [
      ...runtime(process.platform, o.backend).map((asset) => ({ asset, folder: engineRoot })),
      { asset: weights(o.quant, o.source), folder: s.paths.model },
    ];
    s.total = items.reduce((a, { asset }) => a + asset.bytes, 0);
    this.port = await choosePort(this.port);
    signal.throwIfAborted();
    let base = 0;
    const files: string[] = [];
    for (const { asset, folder } of items) {
      signal.throwIfAborted();
      s.file = asset.name;
      s.stage = "checking";
      await mkdir(folder, { recursive: true });
      const { bavail, bsize } = await statfs(folder);
      s.diskFree = bavail * bsize;
      const exists =
        (await stat(join(folder, asset.name)).catch(() => undefined))?.size === asset.bytes;
      if (!exists && offline) throw new Error("MISSING " + asset.name);
      if (!exists && s.diskFree < asset.bytes * 2 + 128 * MiB) throw new Error("DISK_SPACE");
      let start = Date.now(),
        last = 0,
        first = true;
      const file = await download(
        asset,
        folder,
        this.transport,
        signal,
        ({ bytes, attempt, verifying }) => {
          s.stage = verifying ? "verifying" : "downloading";
          s.done = base + bytes;
          s.attempt = attempt;
          const elapsed = Date.now() - start;
          if (first) {
            first = false;
            last = bytes;
            s.rate = 0;
          }
          if (elapsed > 600) {
            const rate = Math.max(0, ((bytes - last) * 1000) / elapsed);
            s.rate = s.rate ? 0.6 * s.rate + 0.4 * rate : rate;
            start = Date.now();
            last = bytes;
          }
        },
      );
      base += asset.bytes;
      files.push(file);
    }
    signal.throwIfAborted();
    s.stage = "extracting";
    s.rate = 0;
    s.file = undefined;
    const model = files.pop()!;
    const path = await unpack(
      files,
      engineRoot,
      signal,
      join(this.home, basename(engineRoot) + ".json"),
      (o.backend === "cuda" ? 1600 : 200) * MiB,
    );
    const keyFile = join(this.home, "server.key");
    const token = await localCredential(keyFile);
    signal.throwIfAborted();
    s.stage = "starting";
    const env = { ...process.env };
    for (const key of Object.keys(env))
      if (key.toUpperCase().startsWith("LLAMA_ARG_")) delete env[key];
    const cwd = dirname(path);
    if (process.platform === "linux") env.LD_LIBRARY_PATH = cwd;
    const cpu = o.backend === "cpu";
    const context = cpu || o.backend === "vulkan" || o.quant === "Q8_0" ? 32768 : 65536;
    const args = [
      "-m",
      model,
      "-a",
      modelId,
      "--host",
      host,
      "--port",
      String(this.port),
      "--api-key-file",
      keyFile,
      "--cors-origins",
      "http://" + host + ":" + this.port,
      "--offline",
      "--no-webui",
      "--no-slots",
      "--no-chat-input-special",
      "--jinja",
      "--reasoning",
      "off",
      "--parallel",
      "1",
      "--cache-prompt",
      "--cache-ram",
      "0",
      "--no-cache-idle-slots",
      "--no-context-shift",
      "-c",
      String(context),
      "-ngl",
      cpu ? "0" : "99",
      "-t",
      String(Math.max(1, Math.min(6, Math.floor(cpus().length / 2)))),
      "--flash-attn",
      "on",
      "-ctk",
      "q8_0",
      "-ctv",
      "q8_0",
      "--min-p",
      "0",
      "--top-p",
      "0.95",
      "--temp",
      "0.2",
      "--sleep-idle-seconds",
      "600",
    ];
    if (cpu) args.push("--device", "none");
    const child = spawn(path, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env,
    });
    this.process = child;
    let exit = "";
    let log = "";
    child.stderr.on("data", (buf) => {
      log = (log + String(buf)).slice(-2000);
    });
    const onExit = (message: string) => {
      exit = message;
      if (this.process !== child) return;
      this.process = undefined;
      if (s.stage === "ready") {
        s.origin = undefined;
        s.accessToken = undefined;
        s.stage = "error";
        s.error = message;
      }
    };
    child.once("error", (e) => onExit(failure(e)));
    child.once("exit", (code) =>
      onExit(
        (/out of memory|allocation failed/i.test(log) ? "MEMORY" : "ENGINE_EXIT") + " " + code,
      ),
    );
    const origin = "http://" + host + ":" + this.port;
    const headers = { Authorization: "Bearer " + token };
    for (let i = 0; i < 400; i++) {
      signal.throwIfAborted();
      if (exit) throw new Error(exit);
      const controller = AbortSignal.any([signal, AbortSignal.timeout(1200)]);
      const result = await fetch(origin + "/v1/models", { headers, signal: controller }).catch(
        () => undefined,
      );
      if (result?.ok) {
        const list = (await result.json()) as { data: { id: string; meta: { n_ctx: number } }[] };
        if (!list.data.some((m) => m.id === modelId && m.meta.n_ctx === context))
          throw new Error("MODEL_ID");
        const check = await fetch(origin + "/v1/chat/completions", {
          headers: { ...headers, "Content-Type": "application/json" },
          method: "POST",
          body: JSON.stringify({
            model: modelId,
            messages: [{ role: "user", content: "1+1=" }],
            max_tokens: 2,
            temperature: 0,
          }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
        });
        if (!check.ok || !((await check.json()) as { choices: unknown[] }).choices?.length)
          throw new Error("INFERENCE");
        signal.throwIfAborted();
        if (exit) throw new Error(exit);
        await this.persist(true);
        signal.throwIfAborted();
        if (this.process !== child || exit) throw new Error(exit || "ENGINE_EXIT");
        s.context = context;
        s.origin = origin;
        s.accessToken = token;
        s.stage = "ready";
        return;
      }
      await result?.body?.cancel().catch(() => {});
      await wait(300, undefined, { signal });
    }
    throw new Error("ENGINE_TIMEOUT");
  }
}
