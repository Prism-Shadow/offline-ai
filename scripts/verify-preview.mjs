import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../preview/", import.meta.url));
const manifest = "SHA256SUMS.txt";
const lines = (await readFile(join(dir, manifest), "utf8")).trimEnd().split(/\r?\n/);
const files = new Set(
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((file) => file.isFile() && file.name !== manifest)
    .map((file) => relative(dir, join(file.parentPath, file.name)).split(sep).join("/")),
);

for (const line of lines) {
  const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
  if (!match || !files.delete(match[2])) throw new Error("Unknown or duplicate file in " + line);
  const [, expected, name] = match;
  const hash = createHash("sha256");
  for await (const data of createReadStream(join(dir, name))) hash.update(data);
  if (hash.digest("hex") !== expected) {
    const hint = name.endsWith("Windows-x64.zip") ? " Try git lfs pull first." : "";
    throw new Error("Checksum mismatch for " + name + "." + hint);
  }
}

if (files.size) throw new Error("Not in the manifest: " + [...files].join(", "));
console.log("Verified " + lines.length + " preview files (SHA-256).");
