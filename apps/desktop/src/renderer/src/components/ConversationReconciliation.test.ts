import { DOMImplementation } from "@xmldom/xmldom";
import { act, createElement, Fragment, type RefObject } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionMessage } from "../../../shared/domain";
import { collectToolDetails } from "../lib/activity-details";
import { orbitTranscript } from "../lib/orbit-transcript";
import { ConversationHistory } from "./ChatView";
import source from "./ChatView.tsx?raw";
import type { VirtualConversationHandle } from "./VirtualConversation";

vi.mock("../i18n/index", () => ({
  useLocale: () => "zh-CN",
  getLocale: () => "zh-CN",
  tr: (text: string, values: unknown[] = []) =>
    text.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
}));
vi.mock("./DialogProvider", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("./MarkdownLite", () => ({
  MarkdownLite: ({ text }: { text: string }) => createElement("p", null, text),
}));

const noop = () => undefined;
function slotKey(component: string, session: string): string {
  const key = source.match(new RegExp(`<${component}\\s+key=\\{\x60([^\x60]+)\x60\\}`))?.[1];
  if (!key) throw new Error(`${component} must keep an explicit namespaced session key`);
  return key.replace(/\$\{session\.id\}/, session);
}
function message(id: string, seq: number, role: SessionMessage["role"]): SessionMessage {
  return {
    id,
    seq,
    role,
    sessionId: "session",
    createdAt: "2026-12-03T12:00:00.000Z",
    parts: [{ type: "text", text: `${role} ${seq}` }],
  };
}
function Milestones({ active }: { active: boolean }) {
  return active ? createElement("aside", null, "actual workflow milestone slot") : null;
}

describe("conversation sibling reconciliation", () => {
  let root: Root;
  let container: HTMLDivElement;
  let scrollRef: RefObject<HTMLElement | null>;
  let virtualRef: RefObject<VirtualConversationHandle | null>;

  beforeEach(async () => {
    const document = new DOMImplementation().createDocument(
      "http://www.w3.org/1999/xhtml",
      "html",
      null,
    );
    const nativeElement = document.createElementNS.bind(document);
    const window = {
      document,
      HTMLIFrameElement: class {},
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (callback: FrameRequestCallback) =>
        setTimeout(() => callback(performance.now()), 0),
      cancelAnimationFrame: clearTimeout,
    };
    const prepare = <T extends Element>(element: T): T => {
      Object.defineProperties(element, {
        addEventListener: { value: noop },
        removeEventListener: { value: noop },
        style: { value: {} },
        offsetWidth: { value: 800 },
        offsetHeight: { value: 600 },
        scrollTop: { value: 0, writable: true },
        scrollTo: { value: noop },
        isConnected: { get: () => true },
        getBoundingClientRect: {
          value: () => ({ top: 0, left: 0, width: 800, height: 600, bottom: 600, right: 800 }),
        },
      });
      return element;
    };
    Object.defineProperties(document, {
      createElement: {
        value: (tag: string) => prepare(nativeElement("http://www.w3.org/1999/xhtml", tag)),
      },
      createElementNS: {
        value: (namespace: string | null, tag: string) => prepare(nativeElement(namespace, tag)),
      },
      defaultView: { value: window },
      activeElement: { get: () => document.documentElement },
      addEventListener: { value: noop },
      removeEventListener: { value: noop },
      getSelection: { value: () => null },
    });
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.documentElement.appendChild(host);
    container = host;
    scrollRef = { current: null };
    virtualRef = { current: null };
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(
    messages: SessionMessage[],
    stage: "empty" | "live" | "workflow" | "terminal",
    orbit: boolean,
    legacy = false,
    session = "session",
  ) {
    await act(async () =>
      root.render(
        createElement(
          "section",
          { ref: scrollRef },
          createElement(
            "div",
            { className: "conversation" },
            null,
            stage === "empty" ? null : createElement("header", null, "loading control"),
            createElement(ConversationHistory, {
              key: legacy ? session : slotKey("ConversationHistory", session),
              items: orbitTranscript(messages),
              scrollRef,
              virtualRef,
              sessionId: session,
              child: false,
              workspacePath: null,
              orbit,
              messages,
              toolDetails: collectToolDetails(messages),
              activeToolDetails: new Set<never>(),
              truncatedMessageIds: new Set<string>(),
              onOpenWorkspace: noop,
              onRewriteMessage: async () => undefined,
              onModePreparationChange: noop,
              rewriteDisabled: false,
              editingLocked: false,
              onOpenError: noop,
              onOpenFile: noop,
              allowLocalFiles: false,
            }),
            stage === "live" ? createElement("p", null, "streaming tail") : null,
            stage === "workflow"
              ? createElement(Fragment, null, createElement("div", null, "active tools"))
              : null,
            createElement(Milestones, {
              key: legacy ? session : slotKey("WorkflowRunMilestones", session),
              active: stage !== "empty",
            }),
            stage !== "empty" ? createElement("footer", null, stage) : null,
          ),
        ),
      ),
    );
  }

  function mountedMessageIds() {
    return Array.from(container.getElementsByTagName("article"))
      .map((element) => element.getAttribute("data-message-id"))
      .filter((id) => id !== null);
  }

  for (const orbit of [false, true]) {
    it(`keeps two actual virtualized message DOM rows through sibling transitions in ${orbit ? "Orbit" : "Simple"}`, async () => {
      const user = message("user-1", 1, "user");
      const answer = message("answer-1", 2, "assistant");
      await render([], "empty", orbit);
      await render([user], "live", orbit);
      expect(mountedMessageIds()).toEqual([user.id]);
      for (let round = 0; round < 12; round += 1) {
        for (const stage of ["workflow", "terminal", "live"] as const) {
          await render([user, answer], stage, orbit);
          expect(mountedMessageIds()).toEqual([user.id, answer.id]);
        }
      }
      const next = message("user-2", 3, "user");
      await render([user, answer, next], "live", orbit);
      expect(mountedMessageIds()).toEqual([user.id, answer.id, next.id]);
      await render([], "empty", orbit, false, "other-session");
      expect(mountedMessageIds()).toEqual([]);
    });
  }

  it("reproduces leaked DOM with the old colliding slot keys", async () => {
    vi.spyOn(console, "error").mockImplementation(noop);
    const user = message("legacy-user", 1, "user");
    const answer = message("legacy-answer", 2, "assistant");
    await render([], "empty", false, true);
    await render([user], "live", false, true);
    for (const stage of ["workflow", "terminal", "live", "terminal"] as const) {
      await render([user, answer], stage, false, true);
    }
    expect(mountedMessageIds().filter((id) => id === user.id).length).toBeGreaterThan(1);
    expect(console.error).toHaveBeenCalled();
  });
});
