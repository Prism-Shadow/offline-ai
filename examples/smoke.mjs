/** Run after npm run build. All credentials stay local. */
import { LocalEngine, modelId } from "../dist/index.js";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const [folder, backend, modelDir, engineDir, quant] = process.argv.slice(2);
if (!folder)
  throw Error(
    "Usage: node examples/smoke.mjs DATA_DIR [cpu|cuda|metal|vulkan] [MODEL_DIR] [ENGINE_DIR] [Q4_K_M|Q8_0]",
  );
const home = resolve(folder);
const engine = await LocalEngine.create(home);
const options = { ...engine.state.recommended };
if (backend) options.backend = backend;
if (quant) options.quant = quant;
if (modelDir) engine.setDirectory("model", resolve(modelDir));
if (engineDir) engine.setDirectory("engine", resolve(engineDir));
let restarted;
const timer = setInterval(() => {
  const { stage, done, total, rate } = (restarted ?? engine).snapshot();
  console.log(
    stage,
    Math.round(done / 1e6),
    "/",
    Math.ceil(total / 1e6),
    "MB",
    (rate / 1e6).toFixed(1),
    "MB/s",
  );
}, 2000);
const query = async (s) => {
  assert.equal(s.stage, "ready", s.error || s.stage);
  const url = s.origin + "/v1/chat/completions";
  const data = JSON.stringify({
    model: modelId,
    temperature: 0,
    max_tokens: 32,
    messages: [{ role: "user", content: "只回答 23 加 19 的结果。" }],
  });
  const call = (token) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: data,
      signal: AbortSignal.timeout(90000),
    });
  const denied = await call("wrong-test-token");
  await denied.body?.cancel();
  assert.equal(denied.status, 401);
  const reply = await call(s.accessToken);
  assert.equal(reply.status, 200);
  const result = await reply.json();
  const answer = result.choices[0].message.content;
  console.log(
    process.platform,
    process.arch,
    options.backend,
    options.quant,
    s.context,
    result.model,
    answer,
  );
  assert.match(answer, /42/);
};
let attempts = 0;
try {
  engine.start(options);
  const state = await engine.settled();
  await query(state);
  await engine.close();
  assert.equal(engine.snapshot().stage, "stopped");
  assert.equal(engine.snapshot().accessToken, undefined);
  restarted = await LocalEngine.create(home, async () => {
    attempts++;
    throw Error("Offline restore may not download");
  });
  restarted.restore();
  const restored = await restarted.settled();
  assert.equal(restored.origin, state.origin);
  assert.ok(restored.accessToken === state.accessToken);
  await query(restored);
  assert.equal(attempts, 0);
  console.log("PASS: authenticated chat and restore without downloading");
} finally {
  clearInterval(timer);
  await engine.close();
  if (restarted) await restarted.stop();
}
