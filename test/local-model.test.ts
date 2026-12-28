import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { plan, runtime, weights, valid, type Asset } from "../src/catalog.js";
import { download, failure, probe, type Transport } from "../src/transfer.js";
import { inventory, LocalEngine } from "../src/engine.js";

const parcel = Buffer.from("A pinned local test fixture.");
const asset = (bytes: Buffer): Asset => ({
  name: "fixture.gguf",
  bytes: bytes.length,
  sha: createHash("sha256").update(bytes).digest("hex"),
  url: "https://example.org/fixture",
});
const scratch: string[] = [];
async function folder() {
  const path = await mkdtemp(join(tmpdir(), "penguin-local-"));
  scratch.push(path);
  return path;
}
afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { force: true, recursive: true });
});
function rangeResponse(data: Buffer, start = 0, end = data.length - 1) {
  return new Response(new Uint8Array(data.subarray(start, end + 1)), {
    status: 206,
    headers: { "content-range": "bytes " + start + "-" + end + "/" + data.length },
  });
}
describe("local runtime selection", () => {
  it.each([
    ["win32", "x64", 4000, "cuda", "cuda-12.4-x64.zip"],
    ["win32", "x64", 1400, "cpu", "cpu-x64.zip"],
    ["darwin", "arm64", 0, "metal", "macos-arm64.tar.gz"],
    ["linux", "x64", 0, "cpu", "ubuntu-x64.tar.gz"],
  ] as const)("selects %s %s %i", (os, arch, vram, backend, packageName) => {
    const { available, recommended } = plan(os, arch, vram);
    expect(recommended.backend).toBe(backend);
    expect(valid(recommended, available)).toBe(true);
    const files = runtime(os, backend);
    expect(files[0]!.name).toContain(packageName);
    for (const file of files) expect(file.sha).toMatch(/^[a-f0-9]{64}$/);
    expect(files.length).toBe(backend === "cuda" ? 2 : 1);
  });
  it("does not offer an incompatible runtime or accept renderer-provided switches", () => {
    expect(plan("linux", "arm64").available).toEqual([]);
    expect(valid({ source: "official", quant: "Q4_K_M", backend: "cuda" }, ["cpu"])).toBe(false);
    expect(
      valid({ source: "http://localhost" as "official", quant: "Q4_K_M", backend: "cpu" }, ["cpu"]),
    ).toBe(false);
  });
  it("checks both sources against the same release digest", () => {
    const official = weights("Q4_K_M", "official"),
      mirror = weights("Q4_K_M", "mirror");
    expect(official.sha).toBe(mirror.sha);
    expect(mirror.url).not.toBe(official.url);
    expect(official.bytes).toBe(1561318368);
    expect(weights("Q8_0", "official").bytes).toBe(2679710688);
  });
});
describe("download safety and resume", () => {
  it("clears ready-only state on close while keeping the saved enable flag", async () => {
    const dir = await folder();
    const service = await LocalEngine.create(dir);
    Object.assign(service.state, {
      stage: "ready",
      origin: "http://127.0.0.1:45000",
      accessToken: "test",
      rss: 123,
    });
    const config = join(dir, "install.json");
    await writeFile(config, JSON.stringify({ enabled: true }));
    const closing = service.close();
    expect(service.active).toBe(true);
    expect(service.close()).toBe(closing);
    await closing;
    expect(service.active).toBe(false);
    expect(service.snapshot()).toMatchObject({
      stage: "stopped",
      origin: undefined,
      accessToken: undefined,
      rss: undefined,
    });
    expect(JSON.parse(await readFile(config, "utf8")).enabled).toBe(true);
  });
  it("detects modified and newly added files in an unpacked runtime", async () => {
    const dir = await folder();
    const signal = new AbortController().signal;
    await writeFile(join(dir, "runtime.dll"), "v1");
    const first = await inventory(dir, signal);
    expect(await inventory(dir, signal)).toBe(first);
    await writeFile(join(dir, "runtime.dll"), "v2");
    expect(await inventory(dir, signal)).not.toBe(first);
    await writeFile(join(dir, "runtime.dll"), "v1");
    await writeFile(join(dir, "extra.dll"), "v1");
    expect(await inventory(dir, signal)).not.toBe(first);
  });
  it("retries a temporary failure, verifies the file, and uses the cache offline", async () => {
    let calls = 0;
    const dir = await folder();
    const transport: Transport = async () =>
      ++calls === 1 ? new Response("unavailable", { status: 503 }) : rangeResponse(parcel);
    const ac = new AbortController();
    const get = () => download(asset(parcel), dir, transport, ac.signal, () => {});
    expect(await readFile(await get())).toEqual(parcel);
    await get();
    expect(calls).toBe(2);
  });
  it("keeps completed ranges when cancelled, even across a fresh invocation", async () => {
    const dir = await folder();
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 41, 37);
    const a = asset(bytes);
    const ac = new AbortController();
    const fetched: number[] = [];
    const transport: Transport = async (_, init) => {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get("Range")!)!;
      const first = Number(from);
      fetched.push(first);
      if (first && fetched.length <= 2) {
        for (let retry = 0; retry < 200; retry++) {
          if (
            (await readdir(join(dir, a.name + "." + a.sha.slice(0, 10) + ".parts"))).includes("0")
          )
            break;
          await new Promise((r) => setTimeout(r, 10));
        }
        ac.abort();
        throw new Error("interrupted");
      }
      return rangeResponse(bytes, first, Number(to));
    };
    await expect(download(a, dir, transport, ac.signal, () => {})).rejects.toThrow();
    await download(a, dir, transport, new AbortController().signal, () => {});
    expect(fetched.filter((x) => x === 0)).toHaveLength(1);
    expect(fetched.filter((x) => x !== 0)).toHaveLength(2);
    expect(await readdir(dir)).toEqual([a.name]);
  });
  it("rejects a forged response range without staging a completed file", async () => {
    const dir = await folder();
    await expect(
      download(
        asset(parcel),
        dir,
        async () => rangeResponse(parcel, 1),
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow("RANGE");
    expect(await readdir(dir)).not.toContain("fixture.gguf");
  });
  it("never promotes a corrupt payload", async () => {
    const dir = await folder();
    const forged = Buffer.alloc(parcel.length, 23);
    await expect(
      download(
        asset(parcel),
        dir,
        async () => rangeResponse(forged),
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow("SHA256");
    expect(await readdir(dir)).toEqual([]);
  });
  it("leaves an unrelated file at the destination untouched", async () => {
    const dir = await folder();
    const path = join(dir, "fixture.gguf");
    await writeFile(path, "mine");
    await expect(
      download(
        asset(parcel),
        dir,
        async () => rangeResponse(parcel),
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow("CONFLICT");
    expect(await readFile(path, "utf8")).toBe("mine");
  });
  it("classifies blocked range, HTTP, DNS and free-space failures", async () => {
    expect(
      (await probe(asset(parcel), async () => new Response(null, { status: 403 }))).error,
    ).toBe("HTTP 403");
    expect(
      (await probe(asset(parcel), async () => new Response(null, { status: 200 }))).error,
    ).toBe("RANGE");
    expect(failure(new Error("fetch failed", { cause: { code: "ENOTFOUND" } }))).toBe("DNS");
    expect(failure({ code: "ENOSPC" })).toBe("DISK_SPACE");
  });
  it("does not start downloads on first open or silently redownload missing files on restart", async () => {
    const dir = await folder();
    let calls = 0;
    const engine = await LocalEngine.create(dir, async () => {
      calls++;
      throw Error("offline");
    });
    engine.restore();
    expect(engine.snapshot().stage).toBe("idle");
    if (engine.state.available.length) {
      engine.start(engine.state.options, undefined, true);
      const s = await engine.settled();
      expect(s.stage).toBe("error");
      expect(s.error).toContain("MISSING");
    }
    expect(calls).toBe(0);
  });
});
