// Magpie runs this module in moejs and writes the returned object on connection.
export const agent = {
  id: "mingshen-harness",
  name: "Mingshen Harness",
  dir: "~",
  config: "~/.mingshen-harness/magpie.json",
  format: "json",
  notice: "在 MingshenHarness 中打开供应商设置，扫描本地 Magpie 模型并选择导入。",
};

function copyTextList(value, limit) {
  if (!Array.isArray(value)) return undefined;
  const result = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0 && item.length <= 128 && !result.includes(item)) {
      result.push(item);
      if (result.length === limit) break;
    }
  }
  return result;
}

export function connect({ gateway, models }) {
  const output = [];
  const seen = Object.create(null);
  for (const model of models || []) {
    if (!model || typeof model.id !== "string" || !model.id || model.id.length > 256 || seen[model.id]) continue;
    seen[model.id] = true;
    const entry = { id: model.id, name: typeof model.name === "string" && model.name && model.name.length <= 256 ? model.name : model.id };
    if (Number.isSafeInteger(model.context) && model.context > 0) entry.context = model.context;
    if (Number.isSafeInteger(model.output) && model.output > 0) entry.output = model.output;
    if (typeof model.images === "boolean") entry.images = model.images;
    if (typeof model.tool_calls === "boolean") entry.tool_calls = model.tool_calls;
    if (typeof model.parallel_tool_calls === "boolean") entry.parallel_tool_calls = model.parallel_tool_calls;
    const efforts = copyTextList(model.efforts, 32);
    const endpoints = copyTextList(model.native_endpoints, 32);
    if (efforts) entry.efforts = efforts;
    if (endpoints) entry.native_endpoints = endpoints;
    output.push(entry);
    if (output.length === 5000) break;
  }
  return {
    schemaVersion: 1,
    id: "mingshen-harness",
    name: "Mingshen Harness",
    "magpie.baseUrl": gateway.v1,
    "magpie.apiKey": gateway.key,
    "magpie.apiStyle": "chat_completions",
    models: output,
  };
}
