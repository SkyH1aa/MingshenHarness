import "./bootstrap.css";
import { waitForBootstrapPaint } from "./lib/startup-renderer-paint";

function requiredRoot(): HTMLElement {
  const element = document.getElementById("root");
  if (!element) throw new Error("Missing renderer root");
  return element;
}

const root = requiredRoot();

const quickChatSurface =
  new URLSearchParams(window.location.search).get("surface") === "quick-chat";

function report(source: "window" | "promise", cause: unknown): void {
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : "Unhandled renderer error";
  void window.mingshen
    .reportRuntimeError({
      source,
      message: message.slice(0, 16000),
      ...(cause instanceof Error && cause.stack ? { stack: cause.stack.slice(0, 16000) } : {}),
    })
    .catch(() => undefined);
}

window.addEventListener("error", (event) => report("window", event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => report("promise", event.reason));

function renderLoading(): void {
  if (quickChatSurface) document.body.dataset.surface = "quick-chat";

  const shell = document.createElement("main");
  shell.className = "boot-shell";
  shell.setAttribute("role", "status");
  shell.setAttribute("aria-live", "polite");

  const mark = document.createElement("div");
  mark.className = "boot-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = "<span></span><span></span><span></span>";

  const title = document.createElement("div");
  title.className = "boot-title";
  title.textContent = quickChatSurface ? "Haiming" : "Mingshen Harness";

  const status = document.createElement("div");
  status.className = "boot-status";
  status.textContent = quickChatSurface ? "正在打开快捷对话" : "正在加载工作区";

  shell.append(mark, title, status);
  root.replaceChildren(shell);
}

function renderFailure(cause: unknown): void {
  const shell = document.createElement("main");
  shell.className = "boot-shell boot-shell--error";
  shell.setAttribute("role", "alert");

  const title = document.createElement("h1");
  title.textContent = "工作区加载失败";
  const detail = document.createElement("p");
  detail.textContent = cause instanceof Error ? cause.message : String(cause);
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "重新加载";
  retry.addEventListener("click", () => window.location.reload());

  shell.append(title, detail, retry);
  root.replaceChildren(shell);
}

async function mountApplication(): Promise<void> {
  renderLoading();

  if (!quickChatSurface) {
    await waitForBootstrapPaint(() => window.mingshen.reportStartupPainted());
  }

  await import("./main");
}

void mountApplication().catch((cause) => {
  report("promise", cause);
  renderFailure(cause);
});
