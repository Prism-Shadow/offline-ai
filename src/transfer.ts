import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { Asset } from "./catalog.js";

export type Transport = typeof fetch;
export type Transfer = { bytes: number; attempt: number; verifying: boolean };
const chunk = 8 * 1024 * 1024;
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
export function failure(e: unknown) {
  const text = [codeOf((e as Error)?.cause), codeOf(e), (e as Error)?.message]
    .filter(Boolean)
    .join(" ");
  if (/ENOSPC|DISK_SPACE/.test(text)) return "DISK_SPACE";
  if (/EACCES|EPERM|EROFS/.test(text)) return "PERMISSION";
  if (/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/.test(text)) return "DNS";
  if (/CERT|TLS|SSL/.test(text)) return "TLS";
  if (/TIMEOUT|timed out|Timeout/.test(text)) return "TIMEOUT";
  if (/PROXY|407/.test(text)) return "PROXY";
  if (
    /ECONNREFUSED|ECONNRESET|OFFLINE|fetch failed|DISCONNECTED|network|socket|terminated/i.test(
      text,
    )
  )
    return "NETWORK";
  return text.replace(/https?:\/\/[^\s]+/gi, "[URL]").slice(0, 200) || "NETWORK";
}
async function regular(file: string) {
  const record = await lstat(file).catch((e) => {
    if (codeOf(e) !== "ENOENT") throw e;
    return undefined;
  });
  if (record && (!record.isFile() || record.nlink > 1)) throw new Error("UNSAFE_PATH");
  return record;
}
export async function matches(file: string, asset: Asset, signal: AbortSignal) {
  if ((await regular(file))?.size !== asset.bytes) return false;
  const hash = createHash("sha256");
  for await (const data of createReadStream(file, { signal, highWaterMark: 1024 * 1024 }))
    hash.update(data);
  return hash.digest("hex") === asset.sha;
}
function accepted(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
    throw new Error("INSECURE_SOURCE");
}

/** Bounded range workers, restartable across process exits. A completed part is
 * renamed only after its byte count and exact Content-Range agree. Signed CDN
 * redirects expire, so a retry always starts at the pinned release URL. */
export async function download(
  asset: Asset,
  directory: string,
  net: Transport,
  signal: AbortSignal,
  progress: (data: Transfer) => void,
) {
  accepted(asset.url);
  await mkdir(directory, { recursive: true });
  const dest = join(directory, asset.name);
  if (await matches(dest, asset, signal)) {
    progress({ bytes: asset.bytes, attempt: 0, verifying: true });
    return dest;
  }
  if (await regular(dest)) throw new Error("CONFLICT " + asset.name);
  const scratch = dest + "." + asset.sha.slice(0, 10) + ".parts";
  await mkdir(scratch, { recursive: true });
  if ((await lstat(scratch)).isSymbolicLink()) throw new Error("UNSAFE_PATH");
  const n = Math.ceil(asset.bytes / chunk);
  const sizes = Array.from({ length: n }, (_, i) => Math.min(chunk, asset.bytes - i * chunk));
  const counts = sizes.map(() => 0);
  const path = (i: number) => join(scratch, String(i));
  const missing: number[] = [];
  const abort = new AbortController();
  const cancel = AbortSignal.any([signal, abort.signal]);
  let retries = 0;
  const publish = (verifying = false) =>
    progress({ bytes: counts.reduce((a, b) => a + b, 0), attempt: retries, verifying });
  for (let i = 0; i < n; i++) {
    if ((await regular(path(i)))?.size === sizes[i]) counts[i] = sizes[i]!;
    else missing.push(i);
  }
  publish();
  async function piece(i: number) {
    const from = i * chunk,
      len = sizes[i]!,
      to = from + len - 1;
    const part = path(i) + ".partial";
    for (let attempt = 0; ; attempt++) {
      cancel.throwIfAborted();
      counts[i] = 0;
      const timer = new AbortController();
      const requestSignal = AbortSignal.any([cancel, timer.signal]);
      const onTimeout = () => timer.abort(new Error("TIMEOUT"));
      const timeout = setTimeout(onTimeout, 30000);
      try {
        await rm(part, { force: true });
        const res = await net(asset.url, {
          headers: { Range: "bytes=" + from + "-" + to },
          signal: requestSignal,
          credentials: "omit",
          cache: "no-store",
        });
        accepted(res.url || asset.url);
        if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
        if (
          !(n === 1 && res.status === 200) &&
          (res.status !== 206 ||
            res.headers.get("content-range") !== "bytes " + from + "-" + to + "/" + asset.bytes)
        )
          throw new Error("RANGE");
        const handle = await open(part, "wx", 0o600);
        try {
          for await (const buf of res.body) {
            requestSignal.throwIfAborted();
            timeout.refresh();
            if (counts[i]! + buf.length > len) throw new Error("RANGE");
            await handle.writeFile(buf);
            counts[i]! += buf.length;
            publish();
          }
        } finally {
          await handle.close();
        }
        if (counts[i] !== len) throw new Error("TRUNCATED");
        await rename(part, path(i));
        return;
      } catch (e) {
        cancel.throwIfAborted();
        const reason = timer.signal.aborted ? "TIMEOUT" : failure(e);
        if (
          attempt >= 3 ||
          /^(PERMISSION|DISK_SPACE|HTTP 40[014]|RANGE|INSECURE_SOURCE)/.test(reason)
        )
          throw new Error(new URL(asset.url).hostname + " · " + reason);
        retries++;
        publish();
        await wait(750 * 2 ** attempt, undefined, { signal: cancel });
      } finally {
        clearTimeout(timeout);
        timer.abort();
      }
    }
  }
  let cursor = 0;
  const jobs = Array.from({ length: Math.min(6, missing.length) }, async () => {
    while (cursor < missing.length) await piece(missing[cursor++]!);
  });
  try {
    await Promise.all(jobs);
  } catch (e) {
    abort.abort();
    await Promise.allSettled(jobs);
    throw e;
  }
  publish(true);
  const tmp = join(scratch, "assembled");
  await rm(tmp, { force: true });
  const handle = await open(tmp, "wx", 0o600);
  const hash = createHash("sha256");
  try {
    for (let i = 0; i < n; i++) {
      for await (const buf of createReadStream(path(i), { signal, highWaterMark: 1024 * 1024 })) {
        hash.update(buf);
        await handle.writeFile(buf);
      }
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  signal.throwIfAborted();
  if (hash.digest("hex") !== asset.sha || (await stat(tmp)).size !== asset.bytes) {
    await rm(scratch, { force: true, recursive: true });
    throw new Error("SHA256 " + asset.name);
  }
  await rename(tmp, dest);
  await rm(scratch, { force: true, recursive: true });
  return dest;
}

export async function probe(asset: Asset, net: Transport) {
  const host = new URL(asset.url).hostname;
  const start = Date.now();
  try {
    const response = await net(asset.url, {
      headers: { Range: "bytes=0-31" },
      signal: AbortSignal.timeout(12000),
      credentials: "omit",
      cache: "no-store",
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("HTTP " + response.status);
    if (
      response.status !== 206 ||
      response.headers.get("content-range") !== "bytes 0-31/" + asset.bytes
    )
      throw new Error("RANGE");
    return { host, ms: Date.now() - start };
  } catch (e) {
    return { host, ms: Date.now() - start, error: failure(e) };
  }
}
