import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import {
  cloneSelectionContent,
  quoteSelection,
  selectionFragmentToMarkdown,
  selectionToolbarPosition,
} from "./selection-markdown";

function markup(source: string): string {
  const document = new DOMParser().parseFromString(`<section>${source}</section>`, "text/xml");
  return selectionFragmentToMarkdown(document.documentElement as unknown as Node);
}

describe("selected conversation Markdown", () => {
  it("preserves inline formatting and safe links while escaping literal markup", () => {
    expect(
      markup(
        'A <strong>bold</strong> <code>part</code> <a href="https://example.org/a">link</a> [literal]',
      ),
    ).toBe("A **bold** `part` [link](<https://example.org/a>) \\[literal\\]");
    expect(markup('<a href="file:///C:/secret">local</a>')).toBe("local");
  });

  it("retains code and omits the injected code toolbar", () => {
    expect(
      markup(
        '<div class="markdown-code-block"><div class="markdown-code-toolbar"><button>Copy</button>ts</div><pre><code class="language-ts">const x = `one`;</code></pre></div>',
      ),
    ).toBe("```ts\nconst x = `one`;\n```");
    expect(markup("<code>a`b</code>")).toBe("``a`b``");
  });

  it("separates paragraphs and lists and quotes all lines", () => {
    expect(markup("<p>First</p><ul><li>One</li><li>Two</li></ul>")).toBe("First\n\n- One\n- Two");
    expect(quoteSelection("A\n\n**B**")).toBe("> A\n>\n> **B**");
  });

  it("retains ordered numbering and serializes tables", () => {
    expect(markup('<ol start="4"><li>Four</li><li>Five</li></ol>')).toBe("4. Four\n5. Five");
    expect(
      markup(
        "<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>One</td><td>Two</td></tr></tbody></table>",
      ),
    ).toBe("| A | B |\n| --- | --- |\n| One | Two |");
  });

  it("does not collapse blank lines inside a selected code block", () => {
    expect(markup("<pre><code>first\n\n\nlast</code></pre>")).toBe("```\nfirst\n\n\nlast\n```");
  });

  it("restores formatting when the range starts and ends inside one semantic node", () => {
    const document = new DOMParser().parseFromString(
      '<section><p><strong>original</strong></p><pre><code class="language-ts">before\n\n\nafter</code></pre></section>',
      "text/xml",
    );
    const boundary = document.documentElement;
    const partial = (node: Node, selected: string) => {
      const range = {
        commonAncestorContainer: node,
        startContainer: node,
        cloneContents: () => {
          const fragment = document.createDocumentFragment();
          fragment.appendChild(document.createTextNode(selected));
          return fragment;
        },
      } as unknown as Range;
      return selectionFragmentToMarkdown(
        cloneSelectionContent(range, boundary as unknown as Element),
      );
    };
    const boldText = boundary.getElementsByTagName("strong").item(0)?.firstChild as unknown as Node;
    const codeText = boundary.getElementsByTagName("code").item(0)?.firstChild as unknown as Node;
    expect(partial(boldText, "igin")).toBe("**igin**");
    expect(partial(codeText, "before\n\n\nafter")).toBe("```ts\nbefore\n\n\nafter\n```");
  });

  it("clamps the toolbar inside a narrow viewport", () => {
    const result = selectionToolbarPosition(
      { left: 2, right: 45, top: 3, bottom: 16 },
      { width: 250, height: 180 },
    );
    expect(result).toEqual({ left: 8, top: 24 });
  });
});
