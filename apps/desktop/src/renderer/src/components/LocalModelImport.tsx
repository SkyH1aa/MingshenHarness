import {
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ProviderProtocol } from "../../../shared/domain";
import {
  LOCAL_MODEL_SOURCES,
  type LocalModelImportInput,
  type LocalModelImportResult,
  type LocalModelScanResult,
  type LocalModelSource,
  type LocalProviderCandidate,
} from "../../../shared/local-models";
import { useLocale } from "../i18n";
import { PROTOCOL_LABELS } from "../lib/format";
import "./LocalModelImport.css";

export const LOCAL_MODEL_SOURCE_NAMES: Record<LocalModelSource, string> = {
  zcode: "Zcode",
  trae: "Trae",
  workbuddy: "Workbuddy",
  codex: "Codex",
  claude_code: "Claude Code",
  codexplusplus: "CodexPlusPlus",
  ccswitch: "CCSwitch",
  magpie: "Magpie",
  commandcode: "CommandCode",
  deepseek_harness: "DeepSeek Harness",
  opencode: "OpenCode",
  qoder: "Qoder",
};

type ModelSelection = Record<string, string[]>;
type CandidateValues = Record<string, string>;
type CandidateConnections = Record<string, { baseUrl: string; protocol: ProviderProtocol | "" }>;
const MANUAL_PROTOCOLS: ProviderProtocol[] = [
  "openai_responses",
  "openai_chat_completions",
  "anthropic_messages",
  "gemini_generate_content",
];
const MODEL_BATCH_SIZE = 100;
const EN_SOURCE_TEXT: Record<string, string> = {
  "已读取可识别的本地模型配置。": "Recognized local model configurations were read.",
  "未找到可读取的模型配置。": "No readable model configuration was found.",
  "配置中没有声明模型。": "The configuration declares no models.",
  "部分模型配置未通过校验，已省略；请检查原配置。":
    "Some model configurations failed validation and were omitted. Check the source configuration.",
  "已读取模型配置，但候选未通过校验；请检查原配置。":
    "The configuration was read, but its candidates failed validation. Check the source configuration.",
  "当前配置格式暂不支持自动读取。": "This configuration format cannot be read automatically yet.",
  "读取来源失败，请检查该来源的配置或权限。":
    "Could not read this source. Check its configuration and permissions.",
  "未明确声明的上下文长度和能力使用保守默认值，请在导入后核实。":
    "Undeclared context limits and capabilities use conservative defaults. Verify them after import.",
  "缓存可能包含内置模型，无法确认其是否为自定义模型或可供外部调用；请选择模型并填写供应商地址、协议和密钥。":
    "The cache may include built-in models; custom status and external access are unverified. Select models and enter their provider address, protocol and key.",
  "模型能力使用保守默认值，请在导入后核对。":
    "Model capabilities use conservative defaults. Verify them after import.",
  "模型能力和未声明的上下文使用保守默认值，导入后请按实际接口核实。":
    "Model capabilities and undeclared context limits use conservative defaults. Verify them against the actual API after import.",
  "第三方凭据、登录或订阅不会迁移；请使用有权调用此接口的 API Key。":
    "Third-party credentials, logins and subscriptions are not migrated. Use an API key authorized for this endpoint.",
  "原配置的协议、地址、请求头或请求参数无法直接映射；请自行确认接口后填写连接信息。":
    "The original protocol, endpoint, request headers or request parameters cannot be mapped directly. Verify the API and enter its connection details.",
  "原配置中的自定义请求头不会导入；依赖请求头的服务可能无法连接。":
    "Custom request headers are not imported. Services requiring them may not connect.",
  "原接口不需要密钥；本应用要求提供 API Key 并发送鉴权头，兼容性需自行确认。":
    "The original endpoint did not require a key. This app requires an API key and sends an authorization header; verify compatibility.",
  "原配置中的自定义请求参数不会迁移，可能影响模型的实际行为。":
    "Custom request parameters are not migrated and may affect the model's behavior.",
  "此结果只来自所选配置文件，未合并其他配置层或内置模型目录；请核实当前生效的协议和地址。":
    "These results come only from the selected configuration file; other configuration layers and the built-in model catalog are not merged. Verify the active protocol and endpoint.",
  "兼容参数及自定义请求头不会迁移。":
    "Compatibility parameters and custom request headers are not migrated.",
  "仅迁移可识别的接口地址及字面 API Key；第三方登录、订阅和其他凭据不会迁移。":
    "Only recognized endpoints and literal API keys are migrated. Third-party logins, subscriptions and other credentials are not migrated.",
  "原配置的协议、地址或认证无法可靠映射；请确认并填写供应商地址、协议和 API Key。":
    "The original protocol, endpoint or authentication cannot be mapped reliably. Verify and enter the provider address, protocol and API key.",
  "原配置包含敏感信息，请确认并填写供应商地址、协议和 API Key。":
    "The original configuration contains sensitive information. Verify and enter the provider address, protocol and API key.",
  "此结果仅来自当前配置文件，未合并其他配置层或内置模型目录；请核实当前生效配置。":
    "Results come only from the current configuration file; other layers and built-in model catalogs are not merged. Verify the active configuration.",
  "仅识别本地自定义供应商配置，不迁移订阅账户或内置模型目录。":
    "Only local custom provider configurations are recognized. Subscription accounts and built-in model catalogs are not migrated.",
  "未声明的模型能力和上下文使用保守默认值，请在导入后核实。":
    "Undeclared model capabilities and context limits use conservative defaults. Verify them after import.",
  "部分模型未提供完整能力或接口信息；未知能力未启用，接口兼容性及默认上下文长度需自行验证。":
    "Some models lack capability or interface details. Unknown capabilities are disabled; verify compatibility and default context limits.",
  "再次导入已存在的 Magpie 模型会同步明确声明的上下文窗口；保留名称和能力设置，最大输出仅在超过新窗口时下调。":
    "Reimporting existing Magpie models updates their declared context windows. Names and capabilities are kept; output limits are only reduced when they exceed the new window.",
  "部分 Magpie 连接清单无法读取或格式无效，请检查文件。":
    "Some Magpie connection manifests could not be read or are invalid. Check the files.",
  "模型数量超出单次扫描上限，部分模型未显示。":
    "The scan limit was reached; some models are not shown.",
  "Trae 本地模型列表缓存": "Trae local model-list cache",
  "OpenCode 本地模型配置": "OpenCode local model configuration",
  "Qoder 本地模型配置": "Qoder local model configuration",
  "Magpie 本机网关": "Magpie local gateway",
  "Magpie 本机连接清单": "Magpie local connection manifest",
};

export function sourceText(text: string, en: boolean): string {
  return en ? (EN_SOURCE_TEXT[text] ?? text.replace(/ 本地配置$/, " local configuration")) : text;
}

export function initialLocalModelSelection(candidates: LocalProviderCandidate[]): ModelSelection {
  return Object.fromEntries(
    candidates.map((candidate) => [
      candidate.id,
      candidate.connectionRequired ? [] : candidate.models.map((model) => model.modelId),
    ]),
  );
}

export function localModelScanExpired(expiresAt: string, now = Date.now()): boolean {
  const expiry = Date.parse(expiresAt);
  return !Number.isFinite(expiry) || expiry <= now;
}

export function matchingLocalModels(candidate: LocalProviderCandidate, query: string): string[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const provider =
    `${candidate.name} ${LOCAL_MODEL_SOURCE_NAMES[candidate.source]} ${candidate.baseUrl}`.toLocaleLowerCase();
  return candidate.models
    .filter((model) => {
      const searchable = `${provider} ${model.modelId} ${model.displayName}`.toLocaleLowerCase();
      return words.every((word) => searchable.includes(word));
    })
    .map((model) => model.modelId);
}

export function buildLocalModelImportInput(
  scan: LocalModelScanResult,
  selected: ModelSelection,
  names: CandidateValues,
  keys: CandidateValues,
  connections: CandidateConnections = {},
): LocalModelImportInput {
  return {
    scanId: scan.scanId,
    selections: scan.candidates.flatMap((candidate) => {
      const picked = new Set(selected[candidate.id] ?? []);
      const modelIds = candidate.models
        .filter((model) => picked.has(model.modelId))
        .map((model) => model.modelId);
      if (!modelIds.length) return [];
      const name = names[candidate.id]?.trim();
      const apiKey = keys[candidate.id]?.trim();
      const connection = connections[candidate.id];
      return [
        {
          candidateId: candidate.id,
          modelIds,
          ...(name ? { name } : {}),
          ...(apiKey ? { apiKey } : {}),
          ...(candidate.connectionRequired && connection?.baseUrl.trim() && connection.protocol
            ? { baseUrl: connection.baseUrl.trim(), protocol: connection.protocol }
            : {}),
        },
      ];
    }),
  };
}

export function missingLocalModelConnections(
  candidates: LocalProviderCandidate[],
  selected: ModelSelection,
  connections: CandidateConnections,
): LocalProviderCandidate[] {
  return candidates.filter((candidate) => {
    if (!candidate.connectionRequired || !(selected[candidate.id]?.length ?? 0)) return false;
    const connection = connections[candidate.id];
    return !connection?.baseUrl.trim() || !connection.protocol;
  });
}

export function updateLocalModelSelection(
  current: ModelSelection,
  candidateId: string,
  modelIds: string[],
  checked: boolean,
): ModelSelection {
  const next = new Set(current[candidateId] ?? []);
  for (const modelId of modelIds) {
    if (checked) next.add(modelId);
    else next.delete(modelId);
  }
  return { ...current, [candidateId]: [...next] };
}

export function missingLocalModelCredentials(
  candidates: LocalProviderCandidate[],
  selected: ModelSelection,
  keys: CandidateValues,
): LocalProviderCandidate[] {
  return candidates.filter(
    (candidate) =>
      !candidate.credentialAvailable &&
      (selected[candidate.id]?.length ?? 0) > 0 &&
      !keys[candidate.id]?.trim(),
  );
}

export function redactLocalModelError(cause: unknown, secrets: string[]): string {
  return secrets
    .flatMap((secret) => [secret, secret.trim()])
    .filter(Boolean)
    .reduce(
      (message, secret) => message.split(secret).join("[redacted]"),
      cause instanceof Error ? cause.message : String(cause),
    );
}

export function LocalModelImport({ onChanged }: { onChanged: () => Promise<void> }) {
  const en = useLocale() === "en";
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<LocalModelSource[]>([...LOCAL_MODEL_SOURCES]);
  const [customFiles, setCustomFiles] = useState<Partial<Record<LocalModelSource, string>>>({});
  const [gateway, setGateway] = useState("http://127.0.0.1:3425/v1");
  const [gatewayKey, setGatewayKey] = useState("");
  const [manualGateway, setManualGateway] = useState(false);
  const [busy, setBusy] = useState<"scan" | "import" | "file" | null>(null);
  const [scan, setScan] = useState<LocalModelScanResult | null>(null);
  const [selected, setSelected] = useState<ModelSelection>({});
  const [names, setNames] = useState<CandidateValues>({});
  const [keys, setKeys] = useState<CandidateValues>({});
  const [connections, setConnections] = useState<CandidateConnections>({});
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<LocalModelImportResult | null>(null);
  const [clock, setClock] = useState(Date.now());
  const generation = useRef(0);
  const busyRef = useRef(false);

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (!scan) return;
    setClock(Date.now());
    const remaining = Date.parse(scan.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      Math.min(remaining + 1, 2147483647),
    );
    return () => window.clearTimeout(timer);
  }, [scan]);

  const expired = scan ? localModelScanExpired(scan.expiresAt, clock) : false;
  const selection = scan
    ? buildLocalModelImportInput(scan, selected, names, keys, connections)
    : null;
  const selectedCount =
    selection?.selections.reduce((total, item) => total + item.modelIds.length, 0) ?? 0;
  const missingCredentials = scan
    ? missingLocalModelCredentials(scan.candidates, selected, keys)
    : [];
  const missingConnections = scan
    ? missingLocalModelConnections(scan.candidates, selected, connections)
    : [];
  const matches =
    scan?.candidates.map((candidate) => ({
      candidate,
      ids: matchingLocalModels(candidate, query),
    })) ?? [];
  const matchingCount = matches.reduce((total, item) => total + item.ids.length, 0);
  const allMatchingSelected =
    matchingCount > 0 &&
    matches.every(({ candidate, ids }) => {
      const selectedIds = new Set(selected[candidate.id] ?? []);
      return ids.every((modelId) => selectedIds.has(modelId));
    });

  function clearScan() {
    setScan(null);
    setSelected({});
    setNames({});
    setKeys({});
    setConnections({});
    setVisibleCounts({});
    setQuery("");
    setNotice(null);
    setError(null);
  }

  function togglePanel() {
    if (busyRef.current) return;
    generation.current += 1;
    if (open) {
      clearScan();
      setGatewayKey("");
      setManualGateway(false);
      setCustomFiles({});
      setSources([...LOCAL_MODEL_SOURCES]);
      setGateway("http://127.0.0.1:3425/v1");
    }
    setOpen(!open);
  }

  async function chooseFile(source: LocalModelSource) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy("file");
    setError(null);
    const ticket = ++generation.current;
    try {
      const path = await window.mingshen.chooseLocalModelFile(source);
      if (ticket !== generation.current) return;
      if (path) {
        clearScan();
        setCustomFiles((previous) => ({ ...previous, [source]: path }));
      }
    } catch (cause) {
      if (ticket === generation.current)
        setError(redactLocalModelError(cause, [gatewayKey, ...Object.values(keys)]));
    } finally {
      if (ticket === generation.current) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  }

  async function runScan() {
    if (busyRef.current || !sources.length) return;
    busyRef.current = true;
    setBusy("scan");
    clearScan();
    const ticket = ++generation.current;
    try {
      const result = await window.mingshen.scanLocalModels({
        sources,
        customFiles: sources.flatMap((source) =>
          customFiles[source] ? [{ source, path: customFiles[source] as string }] : [],
        ),
        ...(sources.includes("magpie") && manualGateway
          ? {
              magpieGateway: {
                baseUrl: gateway.trim(),
                ...(gatewayKey ? { apiKey: gatewayKey } : {}),
              },
            }
          : {}),
      });
      if (ticket !== generation.current) return;
      setGatewayKey("");
      setScan(result);
      setClock(Date.now());
      setSelected(initialLocalModelSelection(result.candidates));
    } catch (cause) {
      if (ticket === generation.current)
        setError(redactLocalModelError(cause, [gatewayKey, ...Object.values(keys)]));
    } finally {
      if (ticket === generation.current) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  }

  async function runImport() {
    if (
      busyRef.current ||
      !scan ||
      localModelScanExpired(scan.expiresAt) ||
      !selection?.selections.length ||
      missingCredentials.length ||
      missingConnections.length
    )
      return;
    busyRef.current = true;
    setBusy("import");
    setError(null);
    const ticket = ++generation.current;
    try {
      const result = await window.mingshen.importLocalModels(selection);
      if (ticket === generation.current) {
        setScan(null);
        setSelected({});
        setNames({});
        setKeys({});
        setConnections({});
        setVisibleCounts({});
        setGatewayKey("");
        setNotice(result);
      }
      try {
        await onChanged();
      } catch {
        if (ticket === generation.current)
          setError(
            en
              ? "Import completed, but the provider list could not refresh. Reopen settings to refresh it."
              : "导入已完成，但供应商列表刷新失败。请重新打开设置刷新列表。",
          );
      }
    } catch (cause) {
      if (ticket === generation.current)
        setError(redactLocalModelError(cause, [gatewayKey, ...Object.values(keys)]));
    } finally {
      if (ticket === generation.current) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  }

  return (
    <div className="local-model-import">
      <button
        className="btn btn--secondary local-model-import__toggle"
        type="button"
        onClick={togglePanel}
        disabled={busy !== null}
        aria-expanded={open}
        data-testid="local-model-import-toggle"
      >
        {open ? (
          <ChevronDown aria-hidden="true" size={16} />
        ) : (
          <ChevronRight aria-hidden="true" size={16} />
        )}
        {en ? "Import local models" : "导入本地模型"}
      </button>
      {open ? (
        <section
          className="local-model-import__body"
          aria-label={en ? "Import local models" : "导入本地模型"}
          aria-busy={busy !== null}
          data-testid="local-model-import-panel"
        >
          <p className="form-note">
            {en
              ? "Scanning reads local configuration and credentials and may contact the local Magpie gateway. Review models before importing; imported keys use provider credential storage."
              : "扫描会读取本地配置及凭据，并可能连接本机 Magpie 网关。导入前请核对模型；导入的密钥使用供应商凭据存储。"}
          </p>
          <fieldset className="field-group local-model-import__sources" disabled={busy !== null}>
            <legend>{en ? "Sources" : "来源"}</legend>
            {LOCAL_MODEL_SOURCES.map((source) => (
              <div className="local-model-import__source" key={source}>
                <label className="check-row" title={LOCAL_MODEL_SOURCE_NAMES[source]}>
                  <input
                    type="checkbox"
                    checked={sources.includes(source)}
                    data-testid={`local-model-source-${source}`}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      clearScan();
                      if (source === "magpie" && !checked) {
                        setGatewayKey("");
                        setManualGateway(false);
                      }
                      setSources((current) =>
                        checked ? [...current, source] : current.filter((item) => item !== source),
                      );
                    }}
                  />
                  <span>{LOCAL_MODEL_SOURCE_NAMES[source]}</span>
                </label>
                <button
                  className="icon-button"
                  type="button"
                  data-testid={`local-model-file-${source}`}
                  disabled={!sources.includes(source)}
                  title={
                    en
                      ? `Choose ${LOCAL_MODEL_SOURCE_NAMES[source]} configuration file`
                      : `选择 ${LOCAL_MODEL_SOURCE_NAMES[source]} 配置文件`
                  }
                  aria-label={
                    en
                      ? `Choose ${LOCAL_MODEL_SOURCE_NAMES[source]} configuration file`
                      : `选择 ${LOCAL_MODEL_SOURCE_NAMES[source]} 配置文件`
                  }
                  onClick={() => void chooseFile(source)}
                >
                  <FolderOpen aria-hidden="true" size={15} />
                </button>
                {customFiles[source] ? (
                  <span
                    className="local-model-import__file"
                    data-testid={`local-model-file-path-${source}`}
                    title={customFiles[source]}
                  >
                    {customFiles[source]}
                  </span>
                ) : null}
                {customFiles[source] ? (
                  <button
                    className="icon-button"
                    type="button"
                    data-testid={`local-model-file-clear-${source}`}
                    title={
                      en
                        ? `Clear ${LOCAL_MODEL_SOURCE_NAMES[source]} configuration file`
                        : `清除 ${LOCAL_MODEL_SOURCE_NAMES[source]} 配置文件`
                    }
                    aria-label={
                      en
                        ? `Clear ${LOCAL_MODEL_SOURCE_NAMES[source]} configuration file`
                        : `清除 ${LOCAL_MODEL_SOURCE_NAMES[source]} 配置文件`
                    }
                    onClick={() => {
                      clearScan();
                      setCustomFiles((current) => {
                        const next = { ...current };
                        delete next[source];
                        return next;
                      });
                    }}
                  >
                    <X aria-hidden="true" size={14} />
                  </button>
                ) : null}
              </div>
            ))}
          </fieldset>
          {sources.includes("magpie") ? (
            <details className="local-model-import__gateway">
              <summary>{en ? "Magpie gateway" : "Magpie 网关"}</summary>
              <label className="check-row">
                <input
                  type="checkbox"
                  data-testid="local-model-gateway-manual"
                  checked={manualGateway}
                  disabled={busy !== null}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    clearScan();
                    setManualGateway(checked);
                    if (!checked) setGatewayKey("");
                  }}
                />
                <span>{en ? "Use a manual gateway" : "使用手动网关"}</span>
              </label>
              {manualGateway ? (
                <div className="form-grid form-grid--two">
                  <label className="field">
                    <span>Base URL</span>
                    <input
                      data-testid="local-model-gateway-url"
                      value={gateway}
                      onChange={(event) => {
                        clearScan();
                        setGateway(event.target.value);
                      }}
                      disabled={busy !== null}
                      maxLength={2048}
                      spellCheck={false}
                    />
                    <small>
                      {en
                        ? "Use an HTTP loopback address ending in /v1. Without a key, only matching local manifests are read."
                        : "仅支持以 /v1 结尾的本机 HTTP 回环地址。未填写密钥时只读取匹配的本地连接清单。"}
                    </small>
                  </label>
                  <label className="field">
                    <span>{en ? "API Key (optional)" : "API Key（可选）"}</span>
                    <input
                      data-testid="local-model-gateway-key"
                      type="password"
                      value={gatewayKey}
                      onChange={(event) => {
                        clearScan();
                        setGatewayKey(event.target.value);
                      }}
                      disabled={busy !== null}
                      maxLength={65536}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                </div>
              ) : null}
            </details>
          ) : null}
          <div className="local-model-import__actions">
            <button
              className="btn btn--secondary"
              type="button"
              data-testid="local-model-scan"
              disabled={busy !== null || sources.length === 0}
              onClick={() => void runScan()}
            >
              {busy === "scan" ? (
                <LoaderCircle className="spin" aria-hidden="true" size={15} />
              ) : (
                <RefreshCw aria-hidden="true" size={15} />
              )}
              {en ? "Scan" : "扫描"}
            </button>
          </div>
          {error ? (
            <p className="form-error" role="alert" data-testid="local-model-error">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p
              role="status"
              className="local-model-import__notice"
              data-testid="local-model-result"
            >
              {en
                ? `Imported ${notice.createdModels} models in ${notice.createdProviders} providers; ${notice.updatedModels ?? 0} context windows updated; ${notice.skippedModels} skipped.`
                : `已导入 ${notice.createdProviders} 个供应商、${notice.createdModels} 个模型；更新 ${notice.updatedModels ?? 0} 个上下文窗口；跳过 ${notice.skippedModels} 个模型。`}
            </p>
          ) : null}
          {scan ? (
            <div className="local-model-import__results">
              <section
                className="local-model-import__statuses"
                aria-label={en ? "Source results" : "来源结果"}
              >
                {scan.sources.map((status) => (
                  <div
                    className="local-model-import__status"
                    key={status.source}
                    data-testid={`local-model-status-${status.source}`}
                  >
                    <strong>{LOCAL_MODEL_SOURCE_NAMES[status.source]}</strong>
                    <span>
                      {status.status === "found"
                        ? en
                          ? `Found ${status.candidates}`
                          : `发现 ${status.candidates} 项`
                        : status.status === "not_found"
                          ? en
                            ? "Not found"
                            : "未找到"
                          : status.status === "empty"
                            ? en
                              ? "No models"
                              : "没有模型"
                            : status.status === "unsupported"
                              ? en
                                ? "Not supported"
                                : "暂不支持"
                              : en
                                ? "Error"
                                : "错误"}
                    </span>
                    {status.message ? <small>{sourceText(status.message, en)}</small> : null}
                  </div>
                ))}
              </section>
              {expired ? (
                <p className="form-error" role="alert">
                  {en
                    ? "Scan expired. Scan again before importing."
                    : "扫描结果已过期，请重新扫描后导入。"}
                </p>
              ) : null}
              {scan.candidates.length ? (
                <>
                  <div className="local-model-import__filter">
                    <label className="field">
                      <span>{en ? "Search models" : "搜索模型"}</span>
                      <input
                        data-testid="local-model-search"
                        type="search"
                        value={query}
                        onChange={(event) => {
                          setQuery(event.target.value);
                          setVisibleCounts({});
                        }}
                        disabled={busy !== null}
                      />
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        data-testid="local-model-select-all"
                        checked={allMatchingSelected}
                        disabled={busy !== null || matchingCount === 0}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelected((current) =>
                            matches.reduce(
                              (next, item) =>
                                updateLocalModelSelection(
                                  next,
                                  item.candidate.id,
                                  item.ids,
                                  checked,
                                ),
                              current,
                            ),
                          );
                        }}
                      />
                      <span>{en ? "Select matching models" : "全选匹配模型"}</span>
                    </label>
                  </div>
                  {matchingCount === 0 ? (
                    <p className="form-note">{en ? "No matching models." : "没有匹配的模型。"}</p>
                  ) : null}
                  <div className="local-model-import__candidates">
                    {matches
                      .filter((item) => item.ids.length > 0)
                      .map(({ candidate, ids }) => {
                        const selectedIds = new Set(selected[candidate.id] ?? []);
                        const limit = visibleCounts[candidate.id] ?? MODEL_BATCH_SIZE;
                        const displayedIds = new Set(ids.slice(0, limit));
                        const connection = connections[candidate.id] ?? {
                          baseUrl: "",
                          protocol: "",
                        };
                        return (
                          <div
                            className="local-model-import__candidate"
                            key={candidate.id}
                            data-testid="local-model-candidate"
                            data-candidate-id={candidate.id}
                            data-source={candidate.source}
                          >
                            <div className="local-model-import__candidate-heading">
                              <label className="check-row">
                                <input
                                  type="checkbox"
                                  data-testid="local-model-candidate-select-all"
                                  checked={ids.every((id) => selectedIds.has(id))}
                                  disabled={busy !== null}
                                  onChange={(event) => {
                                    const checked = event.target.checked;
                                    setSelected((current) =>
                                      updateLocalModelSelection(
                                        current,
                                        candidate.id,
                                        ids,
                                        checked,
                                      ),
                                    );
                                  }}
                                />
                                <strong>{candidate.name}</strong>
                              </label>
                              <small>
                                {LOCAL_MODEL_SOURCE_NAMES[candidate.source]} ·{" "}
                                {PROTOCOL_LABELS[candidate.protocol]}
                              </small>
                            </div>
                            <p className="local-model-import__origin">
                              {candidate.baseUrl ? (
                                <>
                                  <code>{candidate.baseUrl}</code> ·{" "}
                                </>
                              ) : null}
                              {sourceText(candidate.origin, en)}
                            </p>
                            {candidate.warnings.map((warning) => (
                              <p className="local-model-import__warning" key={warning}>
                                {sourceText(warning, en)}
                              </p>
                            ))}
                            {candidate.connectionRequired ? (
                              <>
                                <p className="local-model-import__warning">
                                  {en
                                    ? "Models from this source need connection information."
                                    : "该来源模型需要补充连接信息。"}
                                </p>
                                <div className="form-grid form-grid--two">
                                  <label className="field">
                                    <span>Base URL</span>
                                    <input
                                      data-testid="local-model-connection-url"
                                      value={connection.baseUrl}
                                      disabled={busy !== null}
                                      maxLength={2048}
                                      placeholder="https://api.example.com/v1"
                                      spellCheck={false}
                                      onChange={(event) => {
                                        const value = event.target.value;
                                        setConnections((current) => ({
                                          ...current,
                                          [candidate.id]: {
                                            ...(current[candidate.id] ?? {
                                              baseUrl: "",
                                              protocol: "",
                                            }),
                                            baseUrl: value,
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                  <label className="field">
                                    <span>{en ? "Protocol" : "协议"}</span>
                                    <select
                                      data-testid="local-model-connection-protocol"
                                      value={connection.protocol}
                                      disabled={busy !== null}
                                      onChange={(event) => {
                                        const value = event.target.value as ProviderProtocol | "";
                                        setConnections((current) => ({
                                          ...current,
                                          [candidate.id]: {
                                            ...(current[candidate.id] ?? {
                                              baseUrl: "",
                                              protocol: "",
                                            }),
                                            protocol: value,
                                          },
                                        }));
                                      }}
                                    >
                                      <option value="">
                                        {en ? "Select a protocol" : "请选择协议"}
                                      </option>
                                      {MANUAL_PROTOCOLS.map((protocol) => (
                                        <option value={protocol} key={protocol}>
                                          {PROTOCOL_LABELS[protocol]}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                </div>
                              </>
                            ) : null}
                            <div className="form-grid form-grid--two">
                              <label className="field">
                                <span>{en ? "Provider name" : "供应商名称"}</span>
                                <input
                                  data-testid="local-model-alias"
                                  value={names[candidate.id] ?? candidate.name}
                                  disabled={busy !== null}
                                  maxLength={80}
                                  onChange={(event) => {
                                    const value = event.target.value;
                                    setNames((current) => ({ ...current, [candidate.id]: value }));
                                  }}
                                />
                              </label>
                              {!candidate.credentialAvailable ? (
                                <label className="field">
                                  <span>
                                    {en ? "API Key (required to import)" : "API Key（导入时必填）"}
                                  </span>
                                  <input
                                    data-testid="local-model-key"
                                    type="password"
                                    value={keys[candidate.id] ?? ""}
                                    disabled={busy !== null}
                                    maxLength={65536}
                                    onChange={(event) => {
                                      const value = event.target.value;
                                      setKeys((current) => ({ ...current, [candidate.id]: value }));
                                    }}
                                    autoComplete="off"
                                    spellCheck={false}
                                  />
                                </label>
                              ) : (
                                <p className="local-model-import__credential">
                                  {en ? "Credential available locally" : "已发现本地凭据"}
                                </p>
                              )}
                            </div>
                            <div className="local-model-import__models">
                              {candidate.models
                                .filter((model) => displayedIds.has(model.modelId))
                                .map((model) => (
                                  <label className="check-row" key={model.modelId}>
                                    <input
                                      type="checkbox"
                                      data-testid="local-model-model"
                                      data-model-id={model.modelId}
                                      checked={selectedIds.has(model.modelId)}
                                      disabled={busy !== null}
                                      onChange={(event) => {
                                        const checked = event.target.checked;
                                        setSelected((current) =>
                                          updateLocalModelSelection(
                                            current,
                                            candidate.id,
                                            [model.modelId],
                                            checked,
                                          ),
                                        );
                                      }}
                                    />
                                    <span>
                                      {model.displayName}
                                      {model.displayName !== model.modelId ? (
                                        <small>{model.modelId}</small>
                                      ) : null}
                                    </span>
                                  </label>
                                ))}
                            </div>
                            {ids.length > limit ? (
                              <button
                                className="link-button local-model-import__more"
                                type="button"
                                data-testid="local-model-show-more"
                                disabled={busy !== null}
                                onClick={() =>
                                  setVisibleCounts((current) => ({
                                    ...current,
                                    [candidate.id]: limit + MODEL_BATCH_SIZE,
                                  }))
                                }
                              >
                                {en
                                  ? `Show more (${ids.length - Math.min(limit, ids.length)} remaining)`
                                  : `显示更多（剩余 ${ids.length - Math.min(limit, ids.length)} 个）`}
                              </button>
                            ) : null}
                          </div>
                        );
                      })}
                  </div>
                  {missingConnections.length ? (
                    <p
                      className="form-error"
                      role="status"
                      data-testid="local-model-missing-connection"
                    >
                      {en
                        ? "Enter a Base URL and select a protocol for each selected provider requiring a connection."
                        : "请先为已选择的模型填写 Base URL 并选择协议。"}
                    </p>
                  ) : null}
                  {missingCredentials.length ? (
                    <p
                      className="form-error"
                      role="status"
                      data-testid="local-model-missing-credentials"
                    >
                      {en
                        ? "Enter an API Key for each selected provider without local credentials before importing."
                        : "请先为已选择、但未发现本地凭据的供应商填写 API Key。"}
                    </p>
                  ) : null}
                  <div className="local-model-import__actions">
                    <span>
                      {en ? `${selectedCount} models selected` : `已选择 ${selectedCount} 个模型`}
                    </span>
                    <button
                      className="btn btn--primary"
                      type="button"
                      data-testid="local-model-import"
                      disabled={
                        busy !== null ||
                        expired ||
                        selectedCount === 0 ||
                        missingCredentials.length > 0 ||
                        missingConnections.length > 0
                      }
                      onClick={() => void runImport()}
                    >
                      {busy === "import" ? (
                        <LoaderCircle className="spin" aria-hidden="true" size={15} />
                      ) : (
                        <Download aria-hidden="true" size={15} />
                      )}
                      {en ? "Import selected" : "导入所选模型"}
                    </button>
                  </div>
                </>
              ) : (
                <p className="form-note">
                  {en
                    ? "No importable models found. Check the source status or choose a configuration file."
                    : "未发现可导入的模型。请查看来源状态或选择配置文件后重新扫描。"}
                </p>
              )}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
