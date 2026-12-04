import { Check, ChevronDown, ChevronLeft, ChevronRight, GitBranch, Search, X } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  GIT_REFERENCE_PAGE_SIZE,
  GIT_REFERENCE_ROW_HEIGHT,
  gitReferencePage,
  gitReferencePaths,
} from "../lib/git-branched-menu";
import { createGitBranchFocusReturn } from "../lib/git-branched-menu-focus";
import { useFloatingPanel } from "../lib/use-floating-panel";
import "./GitBranchedMenu.css";

interface GitBranchedMenuProps {
  branches: readonly string[];
  value: string;
  disabled: boolean;
  en: boolean;
  focusContextKey: string;
  openRequest?: number;
  onOpenRequestHandled?: () => void;
  onChange: (branch: string | null) => void;
}

export function GitBranchedReferenceTree({
  rows,
  value,
  highlighted,
  onHighlight,
  onSelect,
}: {
  rows: readonly string[];
  value: string;
  highlighted: number;
  onHighlight: (index: number) => void;
  onSelect: (branch: string) => void;
}) {
  const height = 12 + rows.length * GIT_REFERENCE_ROW_HEIGHT;
  const selected = rows.indexOf(value);
  return (
    <div
      className="git-branched-menu__tree"
      style={{ height }}
      onPointerLeave={() => onHighlight(-1)}
    >
      <svg
        className="git-branched-menu__lines"
        width="40"
        height={height}
        aria-hidden="true"
        focusable="false"
      >
        <title>Reference branches</title>
        {rows.length ? (
          <path className="git-branched-menu__base" d={`M 14 0 V ${height - 34}`} />
        ) : null}
        {rows.map((branch, index) => {
          const path = gitReferencePaths(index);
          return (
            <g key={branch}>
              <path className="git-branched-menu__base" d={path.branch} />
              <path
                className="git-branched-menu__reach"
                d={path.reach}
                pathLength="1"
                data-active={
                  (highlighted < 0 ? selected : highlighted) === index ? "true" : undefined
                }
              />
            </g>
          );
        })}
      </svg>
      {rows.map((branch, index) => (
        <button
          key={branch}
          type="button"
          className="git-branched-menu__item"
          data-git-reference={branch}
          data-reference-navigate=""
          aria-pressed={value === branch}
          title={branch}
          onPointerEnter={() => onHighlight(index)}
          onFocus={() => onHighlight(index)}
          onClick={() => onSelect(branch)}
        >
          <GitBranch aria-hidden="true" size={14} />
          <span>{branch}</span>
          {value === branch ? <Check aria-hidden="true" size={14} /> : null}
        </button>
      ))}
    </div>
  );
}

export function GitBranchedMenu({
  branches,
  value,
  disabled,
  en,
  focusContextKey,
  openRequest = 0,
  onChange,
  onOpenRequestHandled,
}: GitBranchedMenuProps) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [highlighted, setHighlighted] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const handledRequest = useRef(0);
  const focusReturn = useRef<ReturnType<typeof createGitBranchFocusReturn> | null>(null);
  const panelId = useId();
  const treeId = `${panelId}-tree`;
  const result = gitReferencePage(branches, query, page);
  const position = useFloatingPanel(open, triggerRef, panelRef, { minWidth: 280, maxHeight: 420 });
  const close = (restore: boolean) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  };
  const show = () => {
    if (disabled) return;
    focusReturn.current?.cancel();
    setQuery("");
    setPage(Math.floor(Math.max(0, branches.indexOf(value)) / GIT_REFERENCE_PAGE_SIZE));
    setExpanded(true);
    setHighlighted(-1);
    setOpen(true);
  };
  useEffect(() => {
    focusReturn.current?.update(triggerRef.current, focusContextKey, disabled);
  }, [focusContextKey, disabled]);
  useEffect(() => () => focusReturn.current?.cancel(), []);

  useEffect(() => {
    if (disabled) setOpen(false);
    else if (openRequest > handledRequest.current) {
      handledRequest.current = openRequest;
      setQuery("");
      setPage(Math.floor(Math.max(0, branches.indexOf(value)) / GIT_REFERENCE_PAGE_SIZE));
      setExpanded(true);
      setOpen(true);
      onOpenRequestHandled?.();
    }
  }, [openRequest, disabled, branches, value, onOpenRequestHandled]);
  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target))
        setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    const visibility = () => {
      if (document.hidden) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", onEscape);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onEscape);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [open]);

  const navigate = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (
      !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    if (event.target === searchRef.current && ["Home", "End"].includes(event.key)) return;
    const items = [
      ...(panelRef.current?.querySelectorAll<HTMLButtonElement>(
        "[data-reference-navigate]:not(:disabled)",
      ) ?? []),
    ].filter((item) => !item.closest("[inert]"));
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : index < 0
            ? event.key === "ArrowDown"
              ? 0
              : items.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
    items[next]?.scrollIntoView({ block: "nearest" });
  };
  const select = (branch: string | null) => {
    if (disabled || (branch !== null && !branches.includes(branch))) return;
    focusReturn.current?.cancel();
    const trigger = triggerRef.current;
    if (trigger && panelRef.current?.contains(trigger.ownerDocument.activeElement))
      focusReturn.current = createGitBranchFocusReturn(trigger, focusContextKey);
    close(true);
    onChange(branch);
  };

  return (
    <div className="git-branched-menu" data-git-branched-menu="nxui">
      <button
        ref={triggerRef}
        type="button"
        className="git-branched-menu__trigger"
        disabled={disabled}
        data-testid="git-compare-branch-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={en ? "Choose comparison branch" : "选择比较分支"}
        title={value || (en ? "Default branch" : "默认分支")}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();
          }
        }}
      >
        <GitBranch aria-hidden="true" size={14} />
        <span>{value || (en ? "Default branch" : "默认分支")}</span>
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role="dialog"
              aria-label={en ? "Compare branch" : "比较分支"}
              className="git-branched-menu__panel"
              data-testid="git-branched-menu-panel"
              style={position}
              onKeyDown={navigate}
            >
              <div className="git-branched-menu__search">
                <Search aria-hidden="true" size={14} />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  aria-label={en ? "Search branches" : "搜索分支"}
                  placeholder={en ? "Search branches" : "搜索分支"}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(0);
                    setHighlighted(-1);
                  }}
                />
                <button
                  type="button"
                  aria-label={en ? "Close comparison branches" : "关闭比较分支"}
                  onClick={() => close(true)}
                >
                  <X aria-hidden="true" size={14} />
                </button>
              </div>
              <nav
                className="git-branched-menu__nav"
                aria-label={en ? "Comparison references" : "比较引用"}
              >
                <button
                  type="button"
                  className="git-branched-menu__head git-branched-menu__default"
                  data-reference-navigate=""
                  onClick={() => select(null)}
                >
                  {en ? "Default branch" : "默认分支"}
                </button>
                <section
                  className="git-branched-menu__section"
                  data-open={expanded ? "true" : undefined}
                >
                  <button
                    type="button"
                    className="git-branched-menu__head"
                    aria-expanded={expanded}
                    aria-controls={treeId}
                    onClick={() => setExpanded((current) => !current)}
                  >
                    <ChevronRight aria-hidden="true" size={13} />
                    <span>{en ? "Branches" : "分支引用"}</span>
                    <span>{result.total}</span>
                  </button>
                  <div id={treeId} className="git-branched-menu__body" inert={!expanded}>
                    <div className="git-branched-menu__fold">
                      <div className="git-branched-menu__scroll">
                        <GitBranchedReferenceTree
                          rows={result.rows}
                          value={value}
                          highlighted={highlighted}
                          onHighlight={setHighlighted}
                          onSelect={select}
                        />
                        {!result.total ? (
                          <p className="git-branched-menu__empty">
                            {en ? "No matching branches" : "没有匹配的分支"}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </section>
              </nav>
              {result.pages > 1 ? (
                <div className="git-branched-menu__paging">
                  <button
                    type="button"
                    aria-label={en ? "Previous branch page" : "分支上一页"}
                    disabled={!result.page}
                    onClick={() => {
                      setPage(result.page - 1);
                      setHighlighted(-1);
                    }}
                  >
                    <ChevronLeft aria-hidden="true" size={14} />
                  </button>
                  <span>
                    {result.offset + 1}–{result.offset + result.rows.length} / {result.total}
                  </span>
                  <button
                    type="button"
                    aria-label={en ? "Next branch page" : "分支下一页"}
                    disabled={result.page + 1 >= result.pages}
                    onClick={() => {
                      setPage(result.page + 1);
                      setHighlighted(-1);
                    }}
                  >
                    <ChevronRight aria-hidden="true" size={14} />
                  </button>
                </div>
              ) : null}
              <p className="git-branched-menu__note">
                {en
                  ? "Comparison only. Your working tree is unchanged."
                  : "仅选择审查基准，不切换或修改工作树。"}
              </p>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
