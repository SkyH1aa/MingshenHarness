import { type ReactNode, useState } from "react";
import { tr } from "../i18n/index";

const PAGE_SIZE = 40;

// Filter the complete catalog before rendering a bounded set of controls.
export function ModelCatalogRows<T>({
  items,
  render,
  selected,
}: {
  items: readonly T[];
  render: (item: T) => ReactNode;
  selected?: T | undefined;
}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const visible = items.slice(0, limit);
  if (selected !== undefined && items.indexOf(selected) >= limit) visible.unshift(selected);
  const remaining = items.length - visible.length;
  return (
    <>
      {visible.map(render)}
      {remaining > 0 ? (
        <button
          type="button"
          className="btn btn--ghost"
          data-model-navigate=""
          onClick={() => setLimit((count) => count + PAGE_SIZE)}
        >
          {tr("显示更多（还有 {0} 个）", [remaining])}
        </button>
      ) : null}
    </>
  );
}
