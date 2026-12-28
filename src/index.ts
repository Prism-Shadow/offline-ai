/** Standalone Node.js entry. Electron is only required by ipc.ts. */
export { LocalEngine } from "./engine.js";
export { plan, build, modelId, runtime, weights } from "./catalog.js";
export type { Asset } from "./catalog.js";
export type { Transport } from "./transfer.js";
export type { Backend, Directory, Options, Quant, Snapshot, Source, Stage } from "./contract.js";
