import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { agent, connect } from "./agent.js";

test("declares a connect-only Magpie agent", async () => {
  const pkg = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
  assert.equal(pkg.magpie.agent, "./agent.js");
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
  assert.equal(value.models.length, 4);
  assert.deepEqual(value.models[0].native_endpoints, ["/v1/responses"]);
  assert.equal(value.models[0].images, true);
  assert.equal(value.models[1].images, false);
  assert.equal(value.models[2].id, "__proto__");
  assert.equal(value.models[3].id, "constructor");
});
