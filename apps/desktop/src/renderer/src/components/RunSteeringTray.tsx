import { Check, LoaderCircle, MessageSquareMore, Pencil, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  MAX_RUN_STEERING_TEXT_CHARS,
  type RunSteeringMessage,
  type RunSteeringState,
} from "../../../shared/run-steering";
import { tr } from "../i18n/index";
import { runtimeText } from "../i18n/runtime";
import { CopyButton } from "./CopyButton";

interface EditingState {
  messageId: string;
  draft: string;
  originalText: string;
  revision: number;
}

function canOperate(state: RunSteeringState, message: RunSteeringMessage): boolean {
  return Boolean(state.accepting) && message.status === "pending" && !message.readOnly;
}

function failureText(cause: unknown): string {
  return runtimeText(cause instanceof Error ? cause.message : String(cause));
}

export function RunSteeringTray({ state }: { state: RunSteeringState | null }) {
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{
    messageId: string;
    text: string;
  } | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const editSessionRef = useRef(0);
  const editLockRef = useRef(false);
  const withdrawLockRef = useRef(false);
  const editingId = editing?.messageId ?? null;

  const messages = state?.messages ?? [];
  const steering = state && messages.length ? state : null;

  useEffect(() => {
    if (!editingId) return;
    const textarea = editorRef.current;
    if (!textarea) return;
    textarea.focus();
    const end = typeof textarea.value === "string" ? textarea.value.length : 0;
    if (typeof textarea.setSelectionRange === "function") textarea.setSelectionRange(end, end);
  }, [editingId]);

  useEffect(() => {
    if (!editingId) return;
    const current = steering?.messages.find((entry) => entry.id === editingId);
    if (steering?.accepting && current?.status === "pending" && !current.readOnly) return;
    editSessionRef.current += 1;
    editLockRef.current = false;
    setEditing(null);
    setEditError(null);
    setSaving(false);
  }, [editingId, steering]);

  if (!steering) return null;

  const hasPending = messages.some((message) => message.status === "pending");
  const actionBusy = saving || withdrawingId !== null;

  const beginEdit = (message: RunSteeringMessage) => {
    if (!canOperate(steering, message) || actionBusy || editing) return;
    editSessionRef.current += 1;
    editLockRef.current = false;
    setActionError(null);
    setEditError(null);
    setEditing({
      messageId: message.id,
      draft: message.text,
      originalText: message.text,
      revision: message.revision ?? 0,
    });
  };

  const cancelEdit = () => {
    if (saving) return;
    editSessionRef.current += 1;
    editLockRef.current = false;
    setEditing(null);
    setEditError(null);
  };

  const saveEdit = async () => {
    if (!editing || editLockRef.current) return;
    const current = messages.find((message) => message.id === editing.messageId);
    if (!current || !canOperate(steering, current)) {
      editSessionRef.current += 1;
      editLockRef.current = false;
      setEditing(null);
      setEditError(null);
      setSaving(false);
      return;
    }
    const text = editing.draft.trim();
    if (!text) {
      setEditError(tr("请输入补充内容。"));
      return;
    }
    if (text.length > MAX_RUN_STEERING_TEXT_CHARS) {
      setEditError(tr("补充内容不能超过 {0} 个字符。", [MAX_RUN_STEERING_TEXT_CHARS]));
      return;
    }
    if (text === editing.originalText.trim()) {
      editSessionRef.current += 1;
      editLockRef.current = false;
      setEditing(null);
      setEditError(null);
      return;
    }
    const sessionToken = ++editSessionRef.current;
    const target = editing;
    const sessionId = steering.sessionId;
    const runId = steering.runId;
    editLockRef.current = true;
    setSaving(true);
    setEditError(null);
    setActionError(null);
    try {
      await window.mingshen.updateRunSteering({
        sessionId,
        runId,
        messageId: target.messageId,
        expectedRevision: target.revision,
        text,
      });
      if (editSessionRef.current !== sessionToken) return;
      editLockRef.current = false;
      editSessionRef.current += 1;
      setEditing(null);
      setSaving(false);
      setEditError(null);
    } catch (cause) {
      if (editSessionRef.current !== sessionToken) return;
      editLockRef.current = false;
      setSaving(false);
      setEditError(failureText(cause));
    }
  };

  const withdrawMessage = async (message: RunSteeringMessage) => {
    if (!canOperate(steering, message) || editLockRef.current || withdrawLockRef.current) return;
    const sessionId = steering.sessionId;
    const runId = steering.runId;
    withdrawLockRef.current = true;
    setWithdrawingId(message.id);
    setActionError(null);
    try {
      await window.mingshen.withdrawRunSteering({
        sessionId,
        runId,
        messageId: message.id,
        expectedRevision: message.revision ?? 0,
      });
      if (editing?.messageId === message.id) {
        editSessionRef.current += 1;
        editLockRef.current = false;
        setEditing(null);
        setEditError(null);
        setSaving(false);
      }
    } catch (cause) {
      setActionError({ messageId: message.id, text: failureText(cause) });
    } finally {
      withdrawLockRef.current = false;
      setWithdrawingId((current) => (current === message.id ? null : current));
    }
  };

  return (
    <section
      className="run-steering"
      data-testid="chat-steering-tray"
      aria-label={tr("运行中补充")}
    >
      <header className="run-steering__header">
        <MessageSquareMore size={14} aria-hidden="true" />
        <strong>{tr("运行中补充")}</strong>
        {steering.accepting && hasPending ? (
          <span>{tr("将在当前回复或工具批次结束后接入。")}</span>
        ) : null}
      </header>
      <div className="run-steering__items">
        {messages.map((message) => {
          const operable = canOperate(steering, message);
          const isEditing = editing?.messageId === message.id;
          const isWithdrawing = withdrawingId === message.id;
          const error = isEditing
            ? editError
            : operable && actionError?.messageId === message.id
              ? actionError.text
              : null;
          return (
            <article
              className={`run-steering__item${isEditing ? " run-steering__item--editing" : ""}`}
              data-testid="chat-steering-message"
              data-status={message.status}
              key={message.id}
            >
              <div className="run-steering__copy">
                <span className={`run-steering__status run-steering__status--${message.status}`}>
                  {tr(
                    message.status === "pending"
                      ? "等待接入"
                      : message.status === "delivered"
                        ? "已接入"
                        : "未应用",
                  )}
                </span>
                {isEditing && editing ? (
                  <div className="run-steering__editor-wrap">
                    <textarea
                      ref={editorRef}
                      className="run-steering__editor"
                      data-testid="chat-steering-editor"
                      aria-label={tr("编辑补充内容")}
                      value={editing.draft}
                      maxLength={MAX_RUN_STEERING_TEXT_CHARS}
                      rows={3}
                      readOnly={saving}
                      onChange={(event) => {
                        const draft = event.target.value;
                        setEditing((current) =>
                          current && current.messageId === message.id
                            ? { ...current, draft }
                            : current,
                        );
                        if (editError) setEditError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === "Escape") {
                          event.preventDefault();
                          cancelEdit();
                          return;
                        }
                        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                          event.preventDefault();
                          void saveEdit();
                        }
                      }}
                    />
                    <div className="run-steering__actions">
                      <button
                        type="button"
                        className="icon-button icon-button--small"
                        data-testid="chat-steering-save"
                        aria-label={tr("保存补充内容")}
                        title={tr("保存补充内容")}
                        disabled={saving}
                        onClick={() => void saveEdit()}
                      >
                        {saving ? (
                          <LoaderCircle className="spin" size={14} aria-hidden="true" />
                        ) : (
                          <Check size={14} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="icon-button icon-button--small"
                        data-testid="chat-steering-cancel"
                        aria-label={tr("取消编辑")}
                        title={tr("取消编辑")}
                        disabled={saving}
                        onClick={cancelEdit}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <p>{message.text}</p>
                )}
                {!isEditing && message.reason ? <small>{runtimeText(message.reason)}</small> : null}
                {error ? (
                  <small className="run-steering__error" role="alert">
                    {error}
                  </small>
                ) : null}
              </div>
              <div className="run-steering__actions run-steering__actions--message">
                {operable && !isEditing ? (
                  <>
                    <button
                      type="button"
                      className="icon-button icon-button--small"
                      data-testid="chat-steering-edit"
                      aria-label={tr("编辑补充内容")}
                      title={tr("编辑补充内容")}
                      disabled={actionBusy || Boolean(editing)}
                      onClick={() => beginEdit(message)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-button icon-button--small"
                      data-testid="chat-steering-withdraw"
                      aria-label={tr("撤销补充")}
                      title={tr("撤销补充")}
                      disabled={actionBusy || Boolean(editing)}
                      onClick={() => void withdrawMessage(message)}
                    >
                      {isWithdrawing ? (
                        <LoaderCircle className="spin" size={14} aria-hidden="true" />
                      ) : (
                        <Undo2 size={14} aria-hidden="true" />
                      )}
                    </button>
                  </>
                ) : null}
                {!isEditing ? (
                  <CopyButton
                    text={message.text}
                    label={tr("复制补充内容")}
                    className="icon-button icon-button--small"
                  />
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
