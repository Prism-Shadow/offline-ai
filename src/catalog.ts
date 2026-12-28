import type { Backend, Options, Quant, Source } from "./contract.js";

export interface Asset {
  name: string;
  url: string;
  bytes: number;
  sha: string;
}
export const modelId = "MiniCPM5-2B";
export const build = "b13304";
const release = "https://github.com/ggml-org/llama.cpp/releases/download/" + build + "/";
const revision = "8ad02b786ab81e33d465e1c80562640c55ab2877";

export function weights(q: Quant, source: Source): Asset {
  const name = modelId + "-" + q + ".gguf";
  const host = source === "mirror" ? "hf-mirror.com" : "huggingface.co";
  return {
    name,
    url: "https://" + host + "/openbmb/MiniCPM5-2B-GGUF/resolve/" + revision + "/" + name,
    bytes: q === "Q8_0" ? 2679710688 : 1561318368,
    sha:
      q === "Q8_0"
        ? "c5415f8989bf88a8288f1b55a3cc371af53c07b0faa220a63bd7a990cfaba078"
        : "ec2d5801640099e97d8d7e8003ad4d81f336e757811f03a26173dddf386602fd",
  };
}
const binary = (
  suffix: string,
  bytes: number,
  sha: string,
  prefix = "llama-" + build + "-bin-",
): Asset => {
  const name = prefix + suffix;
  return { name, url: release + name, bytes, sha };
};
const assets = {
  cuda: binary(
    "win-cuda-12.4-x64.zip",
    387271575,
    "5d35bc5d631b88859768ae503b15653533b0c1d65236a76dd5cfe05e9b150ef0",
  ),
  cudart: binary(
    "win-cuda-12.4-x64.zip",
    391443627,
    "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6",
    "cudart-llama-bin-",
  ),
  vulkan: binary(
    "win-vulkan-x64.zip",
    30533185,
    "d1921e88a33f0d43b6a81cfd2703cecb46fa418c3a126834a6bcf7314f21f1ef",
  ),
  windows: binary(
    "win-cpu-x64.zip",
    27307322,
    "8faafd3b3c02daf102bfcfba21714a6299b1d71511fea34f28cf6c262e90dead",
  ),
  linux: binary(
    "ubuntu-x64.tar.gz",
    24341592,
    "d7de277f65d7238fd8751d9e784e20a87e6db1b2c89204f0d042378ad310c805",
  ),
  metal: binary(
    "macos-arm64.tar.gz",
    17586324,
    "6c4d5ed3789979c6fc1849fea865f81e1bb3cc076eda7c2dfeb5b8a00e27f769",
  ),
};
export const sizes = {
  Q4_K_M: weights("Q4_K_M", "official").bytes,
  Q8_0: weights("Q8_0", "official").bytes,
  cuda: assets.cuda.bytes + assets.cudart.bytes,
  metal: assets.metal.bytes,
  vulkan: assets.vulkan.bytes,
  cpu: process.platform === "win32" ? assets.windows.bytes : assets.linux.bytes,
};
export function plan(platform: string, arch: string, freeGpu = 0) {
  const available: Backend[] =
    platform === "win32" && arch === "x64"
      ? ["cpu", "cuda", "vulkan"]
      : platform === "linux" && arch === "x64"
        ? ["cpu"]
        : platform === "darwin" && arch === "arm64"
          ? ["metal", "cpu"]
          : [];
  const recommended: Options = {
    backend: available.includes("cuda") && freeGpu >= 3600 ? "cuda" : (available[0] ?? "cpu"),
    quant: "Q4_K_M",
    source: "official",
  };
  return { available, recommended };
}
export function runtime(platform: string, b: Backend) {
  if (platform === "darwin") return [assets.metal];
  if (platform === "linux") return [assets.linux];
  if (b === "cuda") return [assets.cuda, assets.cudart];
  return [b === "vulkan" ? assets.vulkan : assets.windows];
}
export function valid(o: Options, choices: Backend[]) {
  return (
    o &&
    choices.includes(o.backend) &&
    (o.quant === "Q4_K_M" || o.quant === "Q8_0") &&
    (o.source === "official" || o.source === "mirror")
  );
}
