import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionQuestionMarker } from "../../../shared/session-catalog";
import { QuestionNavigator } from "./QuestionNavigator";
import { closestQuestionMarker, questionMarkerAtReadingPosition } from "./question-navigation";

vi.mock("../i18n/index", () => ({
  tr: (text: string, values: unknown[] = []) =>
    text.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? "")),
}));

const markers: SessionQuestionMarker[] = [
  { id: "first", seq: 1, ordinal: 1, title: "First" },
  { id: "middle", seq: 11, ordinal: 6, title: "Middle" },
  { id: "last", seq: 21, ordinal: 11, title: "Last" },
];

describe("question navigation", () => {
  it("selects an exact visible marker before falling back to sequence proximity", () => {
    expect(closestQuestionMarker(markers, { id: "middle", seq: 20 })).toBe(markers[1]);
    expect(closestQuestionMarker(markers, { id: "unmarked", seq: 18 })).toBe(markers[2]);
    expect(closestQuestionMarker(markers, { id: "unmarked", seq: 6 })).toBe(markers[0]);
    expect(closestQuestionMarker([...markers].reverse(), { seq: 6 })).toBe(markers[0]);
  });

  it("does not highlight an arbitrary question when the visible position is unavailable", () => {
    expect(closestQuestionMarker(markers, {})).toBeUndefined();
    expect(closestQuestionMarker(markers, { id: "other", seq: Number.NaN })).toBeUndefined();
    expect(closestQuestionMarker([], { seq: 1 })).toBeUndefined();
  });

  it("recomputes the visible marker when an equally sized page replaces the previous page", () => {
    const node = (id: string, seq: string, top: number) => ({
      dataset: { messageId: id, messageSeq: seq },
      getBoundingClientRect: () => ({ top }),
    });
    const previousPage = [node("first", "1", -300), node("middle", "11", 20)];
    const nextPage = [node("middle", "11", -300), node("last", "21", 20)];
    expect(questionMarkerAtReadingPosition(markers, previousPage, 100, false)?.id).toBe("middle");
    expect(questionMarkerAtReadingPosition(markers, nextPage, 100, false)?.id).toBe("last");
    expect(questionMarkerAtReadingPosition(markers, nextPage, 100, true)?.id).toBe("last");
    expect(questionMarkerAtReadingPosition(markers, [], 100, false)).toBeUndefined();
  });

  it("finds the reading line without measuring every row on each scroll frame", () => {
    const measure = vi.fn((top: number) => ({ top }));
    const rows = Array.from({ length: 1024 }, (_, seq) => ({
      dataset: { messageSeq: String(seq), messageId: String(seq) },
      getBoundingClientRect: () => measure(seq * 8),
    }));
    const questions = [0, 990, 1023].map((seq) => ({
      seq,
      id: String(seq),
      ordinal: seq + 1,
      title: "",
    }));
    expect(questionMarkerAtReadingPosition(questions, rows, 990 * 8, false)?.seq).toBe(990);
    expect(measure.mock.calls.length).toBeLessThanOrEqual(11);
    expect(questionMarkerAtReadingPosition(questions, rows, -1, false)?.seq).toBe(0);
    measure.mockClear();
    expect(questionMarkerAtReadingPosition(questions, rows, 0, true)?.seq).toBe(1023);
    expect(measure).not.toHaveBeenCalled();
  });

  it("bounds the rail and labels sampled questions with their global position", () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      id: `marker-${index}`,
      seq: index * 10 + 1,
      ordinal: index * 5 + 1,
      title: index === 1 ? "<unsafe>" : `Question ${index}`,
    }));
    const html = renderToStaticMarkup(
      createElement(QuestionNavigator, {
        markers: many,
        totalQuestions: 121,
        visibleMessages: [],
        scrollRef: { current: null },
        onJump: vi.fn(),
      }),
    );
    expect(html.match(/class="question-nav__marker"/g)).toHaveLength(20);
    expect(html).toContain("跳转到问题 6 / 121：&lt;unsafe&gt;");
    expect(html).not.toContain("marker-20");
  });

  it("does not render a rail for fewer than two questions", () => {
    for (const visible of [[], markers.slice(0, 1)]) {
      expect(
        renderToStaticMarkup(
          createElement(QuestionNavigator, {
            markers: visible,
            totalQuestions: visible.length,
            visibleMessages: [],
            scrollRef: { current: null },
            onJump: vi.fn(),
          }),
        ),
      ).toBe("");
    }
  });
});
