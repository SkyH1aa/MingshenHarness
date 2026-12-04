import { describe, expect, it } from "vitest";
import type { MessagePart } from "../../../shared/domain";
import { collectWorkflowEvidence, localLinkMetadata, workflowToolState } from "./workflow-evidence";

const call = (name: string, command = ""): Extract<MessagePart, { type: "tool_call" }> => ({
  type: "tool_call",
  name,
  callId: "real-call",
  arguments: JSON.stringify({ command }),
  status: "completed",
});
describe("truthful workflow evidence", () => {
  it("uses only local HTTP metadata without credentials, active protocols or remote resources", () => {
    expect(localLinkMetadata("https://example.com/docs?q=secret#part", "Existing title")).toEqual({
      href: "https://example.com/docs?q=secret#part",
      title: "Existing title",
      host: "example.com",
      path: "/docs",
    });
    for (const href of [
      "javascript:alert(1)",
      "file:///secret",
      "data:text/html,x",
      "https://user:pass@example.com",
      "https://example.com/\nremote",
      "//example.com",
    ])
      expect(localLinkMetadata(href)).toBeNull();
  });
  it("extracts actual search-result and fetched URLs, not invented command-log citations", () => {
    const output =
      "1. Official docs\nhttps://example.com/docs\nA returned snippet\n\n2. Unsafe\njavascript:alert(1)\ntext";
    expect(
      collectWorkflowEvidence(call("web_search"), output).sources.map((source) => source.title),
    ).toEqual(["Official docs"]);
    expect(collectWorkflowEvidence(call("run_command"), output).sources).toEqual([]);
    expect(
      collectWorkflowEvidence(
        call("web_fetch"),
        "URL: https://example.com/page\nStatus: 200\n\nBody",
      ).sources[0]?.path,
    ).toBe("/page");
    expect(
      collectWorkflowEvidence(call("web_fetch"), "Request failed for https://example.com").sources,
    ).toEqual([]);
  });
  it("never turns a successful command or a test request into passed tests", () => {
    expect(
      collectWorkflowEvidence(call("exec_command", "pnpm test"), "Process exited with code 0"),
    ).toMatchObject({ testsRequested: true, tests: null });
    expect(
      collectWorkflowEvidence(call("exec_command", "pnpm test"), "Tests 2 passed | 1 failed (3)")
        .tests,
    ).toMatchObject({ passed: 2, failed: 1, total: 3, format: "runner-summary" });
    expect(
      collectWorkflowEvidence(
        call("exec_command"),
        JSON.stringify({
          numPassedTests: 4,
          numFailedTests: 1,
          numPendingTests: 2,
          numTotalTests: 7,
        }),
      ).tests?.skipped,
    ).toBe(2);
    expect(
      collectWorkflowEvidence(
        call("exec_command"),
        JSON.stringify({ numPassedTests: 4, numFailedTests: 1, numTotalTests: 99 }),
      ).tests,
    ).toBeNull();
    expect(collectWorkflowEvidence(call("read_file"), "Tests 2 passed (2)").tests).toBeNull();
  });
  it("preserves explicit failed or denied state even when result data is missing", () => {
    expect(workflowToolState({ ...call("run_command"), status: "denied" }, undefined)).toBe(
      "denied",
    );
    expect(workflowToolState({ ...call("run_command"), status: "running" }, undefined)).toBe(
      "running",
    );
    expect(workflowToolState(call("run_command"), "", true)).toBe("failed");
  });
  it("bounds enhancements but leaves the complete original output untouched", () => {
    const output = `${" at realFunction (src/actual.ts:12:3)\n".repeat(40)}${"x".repeat(300000)}`;
    const evidence = collectWorkflowEvidence(call("run_command"), output, true);
    expect(evidence.enhancedLimitReached).toBe(true);
    expect(evidence.frameCount).toBe(40);
    expect(evidence.frames).toHaveLength(24);
    expect(output.length).toBeGreaterThan(300000);
    expect(
      collectWorkflowEvidence(call("run_command"), "at ordinaryLog (file.ts:1)").frames,
    ).toEqual([]);
  });
  it("rejects overflowing counts and partial source lines at the analysis boundary", () => {
    expect(
      collectWorkflowEvidence(
        call("exec_command"),
        "# tests 9007199254740992\n# pass 9007199254740992\n# fail 0",
      ).tests,
    ).toBeNull();
    expect(
      collectWorkflowEvidence(
        call("exec_command"),
        "Tests 9007199254740992 passed (9007199254740992)",
      ).tests,
    ).toBeNull();
    const output = `${"x".repeat(262100)}\n1. Actual returned source\nhttps://example.com/${"a".repeat(100)}`;
    expect(collectWorkflowEvidence(call("web_search"), output).sources).toEqual([]);
  });
});
