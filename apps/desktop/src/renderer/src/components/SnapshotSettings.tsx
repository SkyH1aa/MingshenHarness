import { RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SnapshotView } from "../../../shared/domain";
import { tr } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import { useDialog } from "./DialogProvider";

type SnapshotWorkspace = { workspacePath: string; snapshotCount: number };

function errorMessage(cause: unknown): string {
  return runtimeText(cause instanceof Error ? cause.message : String(cause));
}

export function SnapshotSettings() {
  const { confirm } = useDialog();
  const [workspaces, setWorkspaces] = useState<SnapshotWorkspace[]>([]);
  const [workspacePath, setWorkspacePath] = useState("");
  const workspaceRef = useRef("");
  const [snapshots, setSnapshots] = useState<SnapshotView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [redoSnapshot, setRedoSnapshot] = useState<{ id: string; workspacePath: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const workspaceRequest = useRef(0);
  const snapshotRequest = useRef(0);
  const [retentionMode, setRetentionMode] = useState<"forever" | "days">("forever");
  const [retentionDays, setRetentionDays] = useState("30");
  const [retentionLoading, setRetentionLoading] = useState(true);
  const [retentionReady, setRetentionReady] = useState(false);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const retentionBusyRef = useRef(false);
  const retentionRequest = useRef(0);
  const [retentionError, setRetentionError] = useState<string | null>(null);
  const [retentionNotice, setRetentionNotice] = useState<string | null>(null);
  const [autoCreate, setAutoCreate] = useState(true);
  const [managedFilesOnly, setManagedFilesOnly] = useState(false);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [preferencesSaving, setPreferencesSaving] = useState(false);
  const [preferencesError, setPreferencesError] = useState<string | null>(null);
  const preferencesRequest = useRef(0);
  const preferencesBusy = useRef(false);

  const loadPreferences = useCallback(async () => {
    const request = ++preferencesRequest.current;
    try {
      const saved = await window.mingshen.getSnapshotPreferences();
      if (request !== preferencesRequest.current) return;
      setAutoCreate(saved.autoCreate);
      setManagedFilesOnly(saved.managedFilesOnly === true);
      setPreferencesReady(true);
      setPreferencesError(null);
    } catch (cause) {
      if (request === preferencesRequest.current) setPreferencesError(errorMessage(cause));
    }
  }, []);

  const savePreferences = async (next: boolean, scoped = false) => {
    if (!preferencesReady || preferencesBusy.current) return;
    preferencesBusy.current = true;
    setPreferencesSaving(true);
    const request = ++preferencesRequest.current;
    try {
      const saved = await window.mingshen.setSnapshotPreferences({
        autoCreate: next,
        ...(next && scoped ? { managedFilesOnly: true } : {}),
      });
      if (request !== preferencesRequest.current) return;
      setAutoCreate(saved.autoCreate);
      setManagedFilesOnly(saved.managedFilesOnly === true);
      setPreferencesError(null);
    } catch (cause) {
      if (request === preferencesRequest.current) setPreferencesError(errorMessage(cause));
    } finally {
      preferencesBusy.current = false;
      if (request === preferencesRequest.current) setPreferencesSaving(false);
    }
  };

  const refreshWorkspaces = useCallback(async () => {
    const request = ++workspaceRequest.current;
    try {
      const next = await window.mingshen.listSnapshotWorkspaces();
      if (request !== workspaceRequest.current) return;
      setWorkspaces(next);
      const selected = next.some((item) => item.workspacePath === workspaceRef.current)
        ? workspaceRef.current
        : (next[0]?.workspacePath ?? "");
      workspaceRef.current = selected;
      setWorkspacePath(selected);
      if (!selected) {
        setSnapshots([]);
        setLoading(false);
      }
    } catch (cause) {
      if (request !== workspaceRequest.current) return;
      setError(errorMessage(cause));
      setLoading(false);
    }
  }, []);

  const refreshSnapshots = useCallback(async (path: string) => {
    const request = ++snapshotRequest.current;
    if (!path) {
      setSnapshots([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await window.mingshen.listWorkspaceSnapshots(path);
      if (request !== snapshotRequest.current || path !== workspaceRef.current) return;
      setSnapshots(next);
      setError(null);
    } catch (cause) {
      if (request !== snapshotRequest.current || path !== workspaceRef.current) return;
      setError(errorMessage(cause));
    } finally {
      if (request === snapshotRequest.current && path === workspaceRef.current) setLoading(false);
    }
  }, []);

  const loadRetention = useCallback(async () => {
    const request = ++retentionRequest.current;
    setRetentionLoading(true);
    try {
      const result = await window.mingshen.getSnapshotRetention();
      if (request !== retentionRequest.current) return;
      setRetentionMode(result.retentionDays === null ? "forever" : "days");
      if (result.retentionDays !== null) setRetentionDays(String(result.retentionDays));
      setRetentionReady(true);
      setRetentionError(null);
    } catch (cause) {
      if (request !== retentionRequest.current) return;
      setRetentionReady(false);
      setRetentionError(errorMessage(cause));
    } finally {
      if (request === retentionRequest.current) setRetentionLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshWorkspaces();
    void loadRetention();
    void loadPreferences();
    return () => {
      workspaceRequest.current += 1;
      snapshotRequest.current += 1;
      retentionRequest.current += 1;
      preferencesRequest.current += 1;
    };
  }, [loadPreferences, loadRetention, refreshWorkspaces]);

  useEffect(() => {
    setSnapshots([]);
    setNotice(null);
    setRedoSnapshot(null);
    if (workspacePath) void refreshSnapshots(workspacePath);
    return () => {
      snapshotRequest.current += 1;
    };
  }, [refreshSnapshots, workspacePath]);

  const changeWorkspace = (path: string) => {
    workspaceRef.current = path;
    snapshotRequest.current += 1;
    setSnapshots([]);
    setError(null);
    setWorkspacePath(path);
  };

  const saveRetention = async () => {
    if (retentionBusyRef.current || !retentionReady) return;
    const days = retentionMode === "forever" ? null : Number(retentionDays);
    if (
      days !== null &&
      (!/^\d+$/.test(retentionDays) || !Number.isInteger(days) || days < 1 || days > 3650)
    ) {
      setRetentionError(tr("请输入 1 到 3650 之间的整数天数。"));
      return;
    }
    retentionBusyRef.current = true;
    setRetentionSaving(true);
    setRetentionError(null);
    setRetentionNotice(null);
    try {
      if (days !== null) {
        const accepted = await confirm({
          title: tr("启用快照定期清理？"),
          description: tr("保存后将后台清理超过保留天数的快照。过期快照将被删除，无法撤销。"),
          confirmLabel: tr("保存保留设置"),
          tone: "danger",
        });
        if (!accepted) return;
      }
      const saved = await window.mingshen.setSnapshotRetention({ retentionDays: days });
      setRetentionMode(saved.retentionDays === null ? "forever" : "days");
      if (saved.retentionDays !== null) setRetentionDays(String(saved.retentionDays));
      setRetentionNotice(tr("快照保留设置已保存。"));
    } catch (cause) {
      setRetentionError(errorMessage(cause));
    } finally {
      retentionBusyRef.current = false;
      setRetentionSaving(false);
    }
  };

  const restore = async (snapshot: { id: string; workspacePath: string }, undo = false) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const accepted = await confirm({
        title: tr("恢复文件快照"),
        description: tr("恢复可能覆盖或删除工作文件夹内的文件。恢复前会创建安全快照。"),
        confirmLabel: tr("恢复快照"),
        tone: "danger",
      });
      if (!accepted) return;
      const result = await window.mingshen.restoreSnapshot(snapshot.id, snapshot.workspacePath);
      if (workspaceRef.current === snapshot.workspacePath) {
        setRedoSnapshot(
          undo ? null : { id: result.safetySnapshotId, workspacePath: snapshot.workspacePath },
        );
        await refreshSnapshots(snapshot.workspacePath);
        setNotice(tr("已恢复 {0} 个文件，移除 {1} 个文件。", [result.restored, result.removed]));
      }
      await refreshWorkspaces();
    } catch (cause) {
      if (workspaceRef.current === snapshot.workspacePath) setError(errorMessage(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const remove = async (snapshot: { id: string; workspacePath: string }) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const accepted = await confirm({
        title: tr("删除文件快照？"),
        description: tr("快照删除后无法恢复，工作文件夹中的当前文件不会被删除。"),
        confirmLabel: tr("删除快照"),
        tone: "danger",
      });
      if (!accepted) return;
      await window.mingshen.deleteSnapshot(snapshot.id, snapshot.workspacePath);
      if (workspaceRef.current === snapshot.workspacePath) {
        if (redoSnapshot?.id === snapshot.id) setRedoSnapshot(null);
        await refreshSnapshots(snapshot.workspacePath);
      }
      await refreshWorkspaces();
    } catch (cause) {
      if (workspaceRef.current === snapshot.workspacePath) setError(errorMessage(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="snapshot-settings">
      <div className="snapshot-heading">
        <h4>
          <RotateCcw aria-hidden="true" size={14} />
          {tr("文件快照")}
        </h4>
        <button
          className="icon-button icon-button--small"
          type="button"
          aria-label={tr("刷新快照")}
          title={tr("刷新快照")}
          disabled={busy}
          onClick={() => {
            setError(null);
            void refreshWorkspaces();
            if (workspaceRef.current) void refreshSnapshots(workspaceRef.current);
          }}
        >
          <RefreshCw aria-hidden="true" size={15} />
        </button>
      </div>
      <label className="settings-row">
        <span>{tr("自动创建完整工作区快照")}</span>
        <input
          type="checkbox"
          data-testid="snapshot-auto-create"
          aria-label={tr("自动创建完整工作区快照")}
          aria-describedby="snapshot-auto-create-description"
          checked={autoCreate}
          disabled={!preferencesReady || preferencesSaving}
          onChange={(event) => void savePreferences(event.target.checked)}
        />
      </label>
      {autoCreate ? (
        <label className="settings-row">
          <span>{tr("受管文件只备份写入目标")}</span>
          <input
            type="checkbox"
            data-testid="snapshot-managed-files"
            aria-label={tr("受管文件只备份写入目标")}
            checked={managedFilesOnly}
            disabled={!preferencesReady || preferencesSaving}
            onChange={(event) => void savePreferences(true, event.target.checked)}
          />
        </label>
      ) : null}
      <p className="quiet-copy" id="snapshot-auto-create-description">
        {tr(
          "默认只备份工具将写入的文件。命令、插件等可能修改其他文件的操作会先创建完整快照。取消勾选第二项可在首次写入前备份整个目录。关闭自动快照后仍可使用 /snapshot，已有快照和恢复前安全备份保留。",
        )}
      </p>
      {preferencesSaving ? <p role="status">{tr("保存中")}</p> : null}
      {preferencesError ? (
        <p className="form-error" role="alert">
          {preferencesError}
          {!preferencesReady ? (
            <button className="btn btn--ghost" type="button" onClick={() => void loadPreferences()}>
              {tr("重试")}
            </button>
          ) : null}
        </p>
      ) : null}
      <label className="field runtime-history-session">
        <span>{tr("快照工作目录")}</span>
        <select
          aria-label={tr("快照工作目录")}
          value={workspacePath}
          onChange={(event) => changeWorkspace(event.target.value)}
          disabled={busy || workspaces.length === 0}
        >
          {workspaces.length === 0 ? <option value="">{tr("还没有文件快照。")}</option> : null}
          {workspaces.map((workspace) => (
            <option key={workspace.workspacePath} value={workspace.workspacePath}>
              {workspace.workspacePath} ({workspace.snapshotCount})
            </option>
          ))}
        </select>
      </label>
      <div className="snapshot-retention">
        <label className="field">
          <span>{tr("快照保留方式")}</span>
          <select
            aria-label={tr("快照保留方式")}
            value={retentionMode}
            disabled={retentionLoading || !retentionReady || retentionSaving}
            onChange={(event) => setRetentionMode(event.target.value as "forever" | "days")}
          >
            <option value="forever">{tr("永久保留")}</option>
            <option value="days">{tr("按天保留")}</option>
          </select>
        </label>
        {retentionMode === "days" ? (
          <label className="field">
            <span>{tr("保留天数")}</span>
            <input
              aria-label={tr("快照保留天数")}
              type="number"
              min={1}
              max={3650}
              step={1}
              value={retentionDays}
              disabled={retentionLoading || !retentionReady || retentionSaving}
              onChange={(event) => setRetentionDays(event.target.value)}
            />
          </label>
        ) : null}
        <button
          className="btn btn--secondary"
          type="button"
          disabled={retentionLoading || !retentionReady || retentionSaving}
          onClick={() => void saveRetention()}
        >
          {retentionSaving ? tr("保存中") : tr("保存保留设置")}
        </button>
      </div>
      <p className="quiet-copy">
        {tr(
          "保留设置适用于所有工作目录。启用按天保留后，过期快照会在后台清理；使用中的工作目录会跳过清理。清理完成后可刷新快照列表。",
        )}
      </p>
      {retentionError ? (
        <p className="form-error" role="alert">
          {retentionError}
          {!retentionReady ? (
            <button className="btn btn--ghost" type="button" onClick={() => void loadRetention()}>
              {tr("重试")}
            </button>
          ) : null}
        </p>
      ) : null}
      {retentionNotice ? <p role="status">{retentionNotice}</p> : null}
      <label className="field catalog-search">
        <span>{tr("筛选快照")}</span>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {loading ? <p role="status">{tr("正在加载记录")}</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {redoSnapshot && redoSnapshot.workspacePath === workspacePath ? (
        <div className="runtime-undo-bar">
          <span>{tr("最近一次快照恢复已创建安全快照。")}</span>
          <button
            className="btn btn--secondary"
            type="button"
            disabled={busy}
            onClick={() => void restore(redoSnapshot, true)}
          >
            {tr("撤销本次恢复")}
          </button>
        </div>
      ) : null}
      <div className="runtime-history-list">
        {snapshots
          .filter((snapshot) =>
            `${snapshot.runId} ${snapshot.createdAt}`
              .toLocaleLowerCase()
              .includes(query.trim().toLocaleLowerCase()),
          )
          .map((snapshot) => (
            <article className="runtime-history-row" key={snapshot.id}>
              <div>
                <strong>{new Date(snapshot.createdAt).toLocaleString()}</strong>
                <span>
                  {tr("{0} 个文件", [snapshot.fileCount])} · {snapshot.runId.slice(0, 8)}
                  {snapshot.kind === "full"
                    ? ` · ${tr("完整快照")}`
                    : snapshot.kind === "partial"
                      ? ` · ${tr("部分检查点")}`
                      : ""}
                </span>
              </div>
              <div className="snapshot-row-actions">
                <button
                  className="btn btn--secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void restore({ id: snapshot.id, workspacePath })}
                >
                  {tr("恢复")}
                </button>
                <button
                  className="icon-button icon-button--small"
                  type="button"
                  aria-label={tr("删除快照")}
                  title={tr("删除快照")}
                  disabled={busy}
                  onClick={() => void remove({ id: snapshot.id, workspacePath })}
                >
                  <Trash2 aria-hidden="true" size={15} />
                </button>
              </div>
            </article>
          ))}
        {!loading && snapshots.length === 0 && !error ? (
          <p className="quiet-copy">{tr("还没有文件快照。")}</p>
        ) : null}
      </div>
    </div>
  );
}
