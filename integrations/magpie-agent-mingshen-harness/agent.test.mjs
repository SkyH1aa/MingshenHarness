import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { agent, connect, pluginVersion } from "./agent.js";

test("declares a connect-only Magpie agent", async () => {
  const pkg = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
  assert.equal(pkg.magpie.agent, "./agent.js");
  assert.equal(pkg.version, "1.4.00");
  assert.equal(pkg.displayVersion, "1.4.00");
  assert.equal(pkg.version, pkg.displayVersion);
  assert.equal(pluginVersion, pkg.displayVersion);
  assert.match(agent.notice, new RegExp(`连接插件 ${pkg.displayVersion.replaceAll(".", "\\.")}`));
  assert.equal(pkg.main, undefined);
  assert.equal(agent.dir, "~");
  assert.equal(agent.config, "~/.mingshen-harness/magpie.json");
  assert.equal(agent.model, undefined);
});

test("exports a bounded deduplicated model snapshot and the provided gateway", () => {
  const value = connect({
    gateway: { v1: "http://127.0.0.1:3425/v1", key: "test-only-key" },
    models: [
      { id: "one/model", context: 131072, output: 8192, images: true, efforts: ["low", "high"], native_endpoints: ["/v1/responses"] },
      { id: "one/model", name: "duplicate" },
      { id: "" },
      { id: "other", images: false },
      { id: "__proto__" },
      { id: "constructor" },
      { id: "__proto__" },
    ],
  });
  assert.equal(value["magpie.baseUrl"], "http://127.0.0.1:3425/v1");
  assert.equal(value["magpie.apiKey"], "test-only-key");
  assert.equal(value["magpie.apiStyle"], "chat_completions");
  assert.equal(value.pluginVersion, "1.4.00");
  assert.equal(value.models.length, 4);
  assert.deepEqual(value.models[0].native_endpoints, ["/v1/responses"]);
  assert.equal(value.models[0].images, true);
  assert.equal(value.models[1].images, false);
  assert.equal(value.models[2].id, "__proto__");
  assert.equal(value.models[3].id, "constructor");
});

test("keeps Magpie's effective per-agent windows without replacing them with model defaults", () => {
  const models = [
    { id: "provider/large", context: 200000, output: 128000 },
    { id: "provider/small", context: 128000, output: 8192 },
    { id: "provider/override", context: 256000, output: 32000 },
    { id: "provider/tiny", context: 4096, output: 8192 },
  ];
  const value = connect({ gateway: { v1: "http://127.0.0.1:3425/v1", key: "fixture" }, models });
  assert.deepEqual(value.models.map(({ context, output }) => ({ context, output })), [
    { context: 200000, output: 128000 },
    { context: 128000, output: 8192 },
    { context: 256000, output: 32000 },
    { context: 4096, output: 4096 },
  ]);
  assert.equal(models[3].output, 8192);
});

test("exports any newly selected window rather than fixing it at 200K", () => {
  for (const context of [64000, 128000, 256000, 512000, 1000000]) {
    const value = connect({
      gateway: { v1: "http://127.0.0.1:3425/v1", key: "fixture" },
      models: [{ id: "provider/model", context, output: 128000 }],
    });
    assert.equal(value.models[0].context, context);
    assert.equal(value.models[0].output, Math.min(128000, context));
  }
});
