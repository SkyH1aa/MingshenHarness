import { ChevronRight } from "lucide-react";
import {
  Children,
  type ComponentProps,
  cloneElement,
  isValidElement,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { LocalReviewFile } from "../../../shared/local-review";
import { useLocale } from "../i18n";
import { type FileTreeNavigationRow, fileTreeKeyAction } from "./FileTreeNavigation";
import { FolderGlyph } from "./FolderGlyph";
import "./FileTree.css";

interface Directory {
  path: string;
  name: string;
  folders: Map<string, Directory>;
  files: LocalReviewFile[];
  count: number;
}

function directory(path: string, name: string): Directory {
  return { path, name, folders: new Map(), files: [], count: 0 };
}

export function makeReviewTree(files: LocalReviewFile[]) {
  const root = directory("", "");
  for (const file of files) {
    let node = root;
    node.count++;
    for (const name of file.path.split("/").slice(0, -1)) {
      let child = node.folders.get(name);
      if (!child) {
        child = directory(node.path ? `${node.path}/${name}` : name, name);
        node.folders.set(name, child);
      }
      child.count++;
      node = child;
    }
    node.files.push(file);
  }
  return root;
}

interface ReviewTreeRow extends FileTreeNavigationRow {
  depth: number;
  path: string;
  label: string;
  count: number;
  file?: LocalReviewFile;
}

export function flattenReviewTree(
  tree: Directory,
  collapsed: ReadonlySet<string>,
): ReviewTreeRow[] {
  const rows: ReviewTreeRow[] = [];
  const append = (node: Directory, parentId: string | null, depth: number) => {
    for (const folder of node.folders.values()) {
      let compact = folder;
      while (!compact.files.length && compact.folders.size === 1) {
        compact = compact.folders.values().next().value as Directory;
      }
      const id = `folder:${compact.path}`;
      const expanded = !collapsed.has(compact.path);
      rows.push({
        id,
        parentId,
        directory: true,
        expanded,
        depth,
        path: compact.path,
        label: node.path ? compact.path.slice(node.path.length + 1) : compact.path,
        count: compact.count,
      });
      if (expanded) append(compact, id, depth + 1);
    }
    for (const file of node.files) {
      rows.push({
        id: `file:${file.path}`,
        parentId,
        directory: false,
        depth,
        path: file.path,
        label: file.path.split("/").at(-1) ?? file.path,
        count: 0,
        file,
      });
    }
  };
  append(tree, null, 0);
  return rows;
}

export function ReviewFileTree({
  files,
  renderFile,
}: {
  files: LocalReviewFile[];
  renderFile: (file: LocalReviewFile) => ReactNode;
}) {
  const en = useLocale() === "en";
  const tree = useMemo(() => makeReviewTree(files), [files]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => flattenReviewTree(tree, collapsed), [tree, collapsed]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const controls = useRef(new Map<string, HTMLElement>());
  const pendingFocus = useRef<string | null>(null);
  const renderedFiles = new Map(
    rows.flatMap((row) => (row.file ? [[row.id, renderFile(row.file)] as const] : [])),
  );
  const selectedId = [...renderedFiles].find(
    ([, node]) =>
      isValidElement<{ className?: string }>(node) &&
      node.props.className?.split(" ").includes("is-selected"),
  )?.[0];
  const activeId = rows.some((row) => row.id === focusedId)
    ? focusedId
    : (selectedId ?? rows[0]?.id);
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const control = controls.current.get(pendingFocus.current);
    if (control) {
      control.focus();
      pendingFocus.current = null;
    }
  });
  const toggle = (path: string, expand?: boolean) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (expand ?? next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const onKey = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const action = fileTreeKeyAction(rows, index, event.key);
    if (!action) return;
    event.preventDefault();
    const row = rows.find((item) => item.id === action.id);
    if (!row) return;
    if (action.type === "focus") {
      pendingFocus.current = row.id;
      setFocusedId(row.id);
      const control = controls.current.get(row.id);
      if (control) {
        pendingFocus.current = null;
        control.focus();
      }
    } else if (action.type === "expand" || action.type === "collapse") {
      toggle(row.path, action.type === "expand");
    } else if (row.directory) toggle(row.path);
    else event.currentTarget.click();
  };
  return (
    <div className="local-review__tree" role="tree" aria-label={en ? "Changed files" : "变更文件"}>
      {rows.map((row, index) => {
        const guides = (
          <span
            className="file-tree__guides"
            aria-hidden="true"
            style={{ width: Math.min(row.depth, 12) * 16 }}
          />
        );
        const attributes = {
          role: "treeitem",
          "aria-level": row.depth + 1,
          "data-tree-id": row.id,
          tabIndex: activeId === row.id ? 0 : -1,
          onFocus: () => setFocusedId(row.id),
          onKeyDown: (event: KeyboardEvent<HTMLElement>) => onKey(event, index),
        };
        if (row.directory) {
          return (
            <button
              key={row.id}
              type="button"
              className="local-review__folder"
              {...attributes}
              ref={(control) => {
                if (control) controls.current.set(row.id, control);
                else controls.current.delete(row.id);
              }}
              aria-expanded={row.expanded}
              title={row.path}
              onClick={() => toggle(row.path)}
            >
              {guides}
              <ChevronRight
                className={row.expanded ? "is-open" : ""}
                size={12}
                aria-hidden="true"
              />
              <FolderGlyph open={Boolean(row.expanded)} />
              <span className="file-tree__name">{row.label}</span>
              <small>{row.count}</small>
            </button>
          );
        }
        const node = renderedFiles.get(row.id);
        let content = node;
        if (isValidElement<{ children?: ReactNode }>(node)) {
          content = cloneElement(node, {
            children: Children.map(node.props.children, (child) => {
              if (!isValidElement<ComponentProps<"button">>(child)) return child;
              if (!child.props.className?.split(" ").includes("local-review__file-main")) {
                return child;
              }
              const originalRef = child.props.ref;
              return cloneElement(child, {
                ...attributes,
                "aria-selected": row.id === selectedId,
                ref: (control: HTMLButtonElement | null) => {
                  if (control) controls.current.set(row.id, control);
                  else controls.current.delete(row.id);
                  if (typeof originalRef === "function") originalRef(control);
                  else if (originalRef) originalRef.current = control;
                },
                onFocus: (event) => {
                  child.props.onFocus?.(event);
                  setFocusedId(row.id);
                },
                onKeyDown: (event) => {
                  child.props.onKeyDown?.(event);
                  if (!event.defaultPrevented) onKey(event, index);
                },
              });
            }),
          });
        }
        return (
          <div key={row.id} className="file-tree__review-row">
            {guides}
            {content}
          </div>
        );
      })}
    </div>
  );
}
