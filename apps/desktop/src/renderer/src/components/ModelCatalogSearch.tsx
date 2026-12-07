import { Search, X } from "lucide-react";
import { type RefObject, useRef } from "react";
import { useLocale } from "../i18n";

export function ModelCatalogSearch({
  query,
  onChange,
  inputRef,
}: {
  query: string;
  onChange: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const en = useLocale() === "en";
  const localRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localRef;
  const label = en ? "Search providers and models" : "搜索供应商与模型";
  const clearLabel = en ? "Clear search" : "清空搜索";
  return (
    <div className="model-catalog-search">
      <Search size={15} aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        aria-label={label}
        placeholder={en ? "Provider, model name or ID" : "供应商、模型名称或 ID"}
        value={query}
        onChange={(event) => onChange(event.currentTarget.value)}
        autoComplete="off"
        spellCheck={false}
      />
      {query ? (
        <button
          type="button"
          aria-label={clearLabel}
          title={clearLabel}
          onClick={() => {
            onChange("");
            ref.current?.focus({ preventScroll: true });
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
