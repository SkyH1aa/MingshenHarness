# shadcn AI Elements base compositions

Upstream: https://github.com/shadcn-ui/ui

Pinned revision: `785028269797bb650d76465df23536869651bf3b` (read 2026-12-03).
License: MIT, Copyright (c) 2023 shadcn; complete text in `LICENSE.shadcn`.

`trace.tsx`, `marker.tsx` and `code-block.tsx` adapt actual source from:

- `apps/v4/registry/bases/base/ui/trace.tsx` (Git blob `dd8676567bd72d32ba695470e797eaf8c66af900`)
- `apps/v4/registry/bases/base/ui/marker.tsx` (Git blob `4fcf772c96f7649cea01ad6f7a688a521a817a42`)
- `apps/v4/registry/bases/base/ui/code-block.tsx` (Git blob `ecb191d6122e9011a6cf2b172bf283f2e1524341`)

`workflow-elements.tsx` applies the upstream compositions and migration mapping
from `apps/v4/content/docs/ai-elements/base/`:
`chain-of-thought.mdx`, `sources.mdx`, `stack-trace.mdx`, `subagent.mdx`,
`terminal.mdx`, `test-results.mdx`, `tool.mdx`, `task.mdx`, `reasoning.mdx`,
`queue.mdx`, `plan.mdx`, and `checkpoint.mdx`. Current upstream uses Trace for
the first eleven patterns, Marker(separator) and a button for Checkpoint; these
are not twelve independently downloadable registry components.

Local changes: replace Tailwind/class-variance-authority/cn with scoped CSS and
existing theme tokens; replace the Base UI collapsible adapter with native
`details`/`summary`, controlled/uncontrolled React state and lazy closed output;
replace IconPlaceholder with the already-installed lucide-react icons. Retain
Trace slots, status values, header/icon/title/content hierarchy, nested steps,
CodeBlock/pre/code output and Marker separator structure. Omit unrelated demo
AI SDK transport, transcript, screenshots and copy/clear features. Applications
provide real labels, events, result parsers, local-only previews and actions.

The adaptation adds no runtime dependencies or remote requests. It does not
expose model-private reasoning, invent tool success or claim pixel parity with
the upstream demo. Closed output stays unmounted unless `keepMounted` is set.
