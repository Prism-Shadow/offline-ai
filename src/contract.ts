/** Renderer-safe contract. No arbitrary path, process arguments, port or URL crosses IPC. */
export type Backend = "cuda" | "vulkan" | "cpu" | "metal";
export type Quant = "Q4_K_M" | "Q8_0";
export type Source = "official" | "mirror";
export interface Options {
  backend: Backend;
  quant: Quant;
  source: Source;
}
export type Stage =
  | "idle"
  | "checking"
  | "downloading"
  | "verifying"
  | "extracting"
  | "starting"
  | "ready"
  | "error"
  | "paused"
  | "stopped";
export type Directory = "model" | "engine";
export interface Snapshot {
  stage: Stage;
  options: Options;
  recommended: Options;
  available: Backend[];
  paths: Record<Directory, string>;
  sizes: Record<Backend | Quant, number>;
  device: string;
  memory: number;
  freeMemory: number;
  gpuMemory?: number;
  freeGpu?: number;
  rss?: number;
  diskFree?: number;
  done: number;
  total: number;
  rate: number;
  file?: string;
  attempt?: number;
  error?: string;
  /** Only on a ready service. Pass to Penguin's credential store, never to logs. */
  accessToken?: string;
  origin?: string;
  context?: number;
  activeProject?: string;
  probes?: { host: string; ms: number; error?: string }[];
}
export type Operation =
  "status" | "install" | "pause" | "stop" | "resume" | "diagnose" | "pick" | "quick";
export type Invoke = (
  op: Operation,
  arg?: { project?: string; options?: Options; directory?: Directory },
) => Promise<Snapshot>;
export const channel = "penguin-local:manage";
