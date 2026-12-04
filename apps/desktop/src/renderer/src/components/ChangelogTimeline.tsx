import { ArrowLeft, ChevronDown, History, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { APP_VERSION } from "../../../shared/release";
import { useLocale } from "../i18n";
import { openAppChangelog } from "../lib/open-app-changelog";
import {
  type BilingualChangelogEntry,
  type ChangelogDocuments,
  type ChangelogLocale,
  loadChangelogDocuments,
  pairChangelogDocuments,
} from "../lib/release-changelog";
import { MarkdownLite } from "./MarkdownLite";
import "./ChangelogTimeline.css";

type ReadingLanguage = ChangelogLocale | "bilingual";
const text = (locale: ChangelogLocale, zh: string, en: string) => (locale === "en" ? en : zh);
const readLocalDocument = (locale: ChangelogLocale) =>
  window.mingshen.readPolicy("changelog", locale);

function displayedLocales(language: ReadingLanguage): readonly ChangelogLocale[] {
  return language === "bilingual" ? ["zh-CN", "en"] : [language];
}

function entryTitle(entry: BilingualChangelogEntry, locale: ChangelogLocale): string {
  return (
    entry.translations[locale]?.title ??
    entry.translations[locale === "en" ? "zh-CN" : "en"]?.title ??
    ""
  );
}

export function ChangelogButton({
  className = "btn btn--secondary",
  onOpen = openAppChangelog,
}: {
  className?: string;
  onOpen?: () => void;
}) {
  const locale = useLocale();
  return (
    <button
      type="button"
      className={className}
      onClick={() => onOpen()}
      data-testid="about-changelog"
    >
      <History size={16} aria-hidden="true" />
      {text(locale, "更新日志", "Changelog")}
    </button>
  );
}

/** A body, not a second modal. DesktopShell owns the only document surface. */
export function ChangelogView({
  source,
  onBack,
}: {
  source?: { locale: ChangelogLocale; text: string };
  onBack?: () => void;
}) {
  const locale = useLocale();
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{
    documents: ChangelogDocuments;
    errors: Partial<Record<ChangelogLocale, string>>;
  }>({ documents: source ? { [source.locale]: source.text } : {}, errors: {} });
  const [loading, setLoading] = useState(true);
  const sourceLocale = source?.locale;
  const sourceText = source?.text;
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly reloads unavailable local translations.
  useEffect(() => {
    let active = true;
    setLoading(true);
    const initial =
      sourceLocale && sourceText !== undefined
        ? { locale: sourceLocale, text: sourceText }
        : undefined;
    setLoaded({ documents: initial ? { [initial.locale]: initial.text } : {}, errors: {} });
    void loadChangelogDocuments(readLocalDocument, initial).then((result) => {
      if (!active) return;
      setLoaded(result);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [sourceLocale, sourceText, retry]);
  return (
    <ChangelogTimeline
      documents={loaded.documents}
      locale={locale}
      loading={loading}
      errors={loaded.errors}
      onRetry={() => setRetry((value) => value + 1)}
      onBack={onBack}
    />
  );
}

export function ChangelogTimeline({
  documents,
  locale,
  currentVersion = APP_VERSION,
  loading = false,
  errors = {},
  onRetry,
  onBack,
}: {
  documents: ChangelogDocuments;
  locale: ChangelogLocale;
  currentVersion?: string;
  loading?: boolean;
  errors?: Partial<Record<ChangelogLocale, string>>;
  onRetry?: () => void;
  onBack?: (() => void) | undefined;
}) {
  const [language, setLanguage] = useState<ReadingLanguage>(locale);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const container = useRef<HTMLElement>(null);
  const parsed = useMemo<ReturnType<typeof pairChangelogDocuments> & { error: string }>(() => {
    try {
      return { ...pairChangelogDocuments(documents), error: "" };
    } catch (cause) {
      return { introductions: {}, entries: [], error: String(cause) };
    }
  }, [documents]);
  const needle = query.trim().toLocaleLowerCase();
  const entries = useMemo(
    () =>
      parsed.entries.filter(
        (entry) =>
          !needle ||
          [
            entry.version,
            ...Object.values(entry.translations).flatMap((value) => [value.title, value.markdown]),
          ].some((value) => value.toLocaleLowerCase().includes(needle)),
      ),
    [parsed.entries, needle],
  );
  const locales = displayedLocales(language);
  const failed = Object.entries(errors);
  const jump = (version: string) => {
    const target = [
      ...(container.current?.querySelectorAll<HTMLElement>("[data-changelog-entry]") ?? []),
    ].find((node) => node.dataset.changelogEntry === version);
    target?.scrollIntoView({ block: "start", behavior: "auto" });
    target?.focus({ preventScroll: true });
  };
  return (
    <section
      className="release-changelog"
      data-testid="app-changelog"
      ref={container}
      aria-label={text(locale, "更新日志", "Changelog")}
      aria-busy={loading}
    >
      <header className="release-changelog__header">
        {onBack ? (
          <button
            className="icon-button"
            type="button"
            title={text(locale, "返回", "Back")}
            onClick={onBack}
          >
            <ArrowLeft size={18} />
          </button>
        ) : null}
        <div>
          <h2>{text(locale, "更新日志", "Changelog")}</h2>
          <p>
            Mingshen Harness <span>{currentVersion}</span>
          </p>
        </div>
      </header>
      <div className="release-changelog__toolbar">
        <label className="release-changelog__search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">{text(locale, "搜索更新记录", "Search changelog")}</span>
          <input
            data-testid="changelog-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={text(locale, "搜索版本或更新内容", "Search versions or changes")}
          />
          {query ? (
            <button
              className="icon-button"
              type="button"
              title={text(locale, "清除搜索", "Clear search")}
              onClick={() => setQuery("")}
            >
              <X size={14} />
            </button>
          ) : null}
        </label>
        <fieldset className="release-changelog__languages segmented-control">
          <legend className="sr-only">{text(locale, "阅读语言", "Reading language")}</legend>
          {(
            [
              ["zh-CN", "中文"],
              ["en", "English"],
              ["bilingual", text(locale, "双语", "Bilingual")],
            ] as const
          ).map(([value, label]) => (
            <button
              type="button"
              key={value}
              className={`segmented-control__item${language === value ? " segmented-control__item--active" : ""}`}
              aria-pressed={language === value}
              onClick={() => setLanguage(value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="release-changelog__source" data-changelog-source="local-documents">
        {locales.map((value) =>
          parsed.introductions[value] ? (
            <div key={value} lang={value}>
              <MarkdownLite text={parsed.introductions[value] ?? ""} documentNavigation />
            </div>
          ) : null,
        )}
      </div>
      {failed.length || parsed.error ? (
        <div className="release-changelog__error" role="alert">
          <p>
            {text(
              locale,
              "部分本地更新记录无法读取，已保留可用内容。",
              "Some local changelog content is unavailable. Available records are retained.",
            )}
          </p>
          <p>{failed.map(([value, error]) => `${value}: ${error}`).join("; ") || parsed.error}</p>
          {onRetry ? (
            <button className="btn btn--secondary" type="button" onClick={onRetry}>
              {text(locale, "重新加载", "Reload")}
            </button>
          ) : null}
        </div>
      ) : null}
      {loading && !parsed.entries.length ? (
        <div className="release-changelog__loading" role="status">
          <span />
          <span />
          <span />
          <p>{text(locale, "正在读取本地更新日志", "Reading local changelog")}</p>
        </div>
      ) : (
        <p className="release-changelog__count" role="status">
          {text(
            locale,
            `显示 ${entries.length} 个版本记录`,
            `${entries.length} version records shown`,
          )}
        </p>
      )}
      <div className="release-changelog__layout">
        {entries.length ? (
          <nav
            className="release-changelog__versions"
            aria-label={text(locale, "版本目录", "Version index")}
          >
            {entries.map((entry) => (
              <button
                type="button"
                key={entry.version}
                data-changelog-version={entry.version}
                aria-current={entry.version === currentVersion ? "true" : undefined}
                onClick={() => jump(entry.version)}
              >
                {entry.version}
                {entry.version === currentVersion ? (
                  <span>{text(locale, "源码", "Source")}</span>
                ) : null}
              </button>
            ))}
          </nav>
        ) : null}
        <div className="release-changelog__timeline">
          {entries.map((entry) => (
            <article
              className="release-changelog__entry"
              key={entry.version}
              data-changelog-entry={entry.version}
              data-changelog-current={entry.version === currentVersion ? "true" : undefined}
              tabIndex={-1}
            >
              <span className="release-changelog__marker" aria-hidden="true" />
              <header>
                <div className="release-changelog__version-line">
                  <h3>{entry.version}</h3>
                  {entry.version === currentVersion ? (
                    <span className="release-changelog__badge">
                      {text(locale, "当前源码", "Current source")}
                    </span>
                  ) : null}
                </div>
                <h4>{entryTitle(entry, language === "en" ? "en" : "zh-CN")}</h4>
              </header>
              <div className="release-changelog__preview">
                {locales.map((value) => (
                  <p key={value} lang={value}>
                    {entry.translations[value]?.preview ||
                      text(
                        locale,
                        "此版本暂无对应语言记录。",
                        "This version has no record in the selected language.",
                      )}
                  </p>
                ))}
              </div>
              <details
                className="release-changelog__details"
                onToggle={(event) => {
                  const open = event.currentTarget.open;
                  setExpanded((current) => {
                    const next = new Set(current);
                    if (open) next.add(entry.version);
                    else next.delete(entry.version);
                    return next;
                  });
                }}
              >
                <summary data-changelog-expand={entry.version}>
                  <span>{text(locale, "阅读完整记录", "Read full record")}</span>
                  <span>
                    {Math.max(
                      ...Object.values(entry.translations).map((value) => value.itemCount),
                      0,
                    )}{" "}
                    {text(locale, "条更新", "changes")}
                  </span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                {expanded.has(entry.version) ? (
                  <div className="release-changelog__full">
                    {locales.map((value) => (
                      <section
                        key={value}
                        lang={value}
                        aria-label={value === "en" ? "English" : "中文"}
                      >
                        {language === "bilingual" ? (
                          <h5>{value === "en" ? "English" : "中文"}</h5>
                        ) : null}
                        {entry.translations[value] ? (
                          <MarkdownLite
                            text={entry.translations[value]?.markdown ?? ""}
                            documentNavigation
                          />
                        ) : (
                          <p>
                            {text(
                              locale,
                              "此版本暂无对应语言记录。",
                              "This version has no record in the selected language.",
                            )}
                          </p>
                        )}
                      </section>
                    ))}
                  </div>
                ) : null}
              </details>
            </article>
          ))}
          {!loading && !entries.length ? (
            <div className="release-changelog__empty">
              <History size={24} aria-hidden="true" />
              <h3>
                {text(
                  locale,
                  query ? "没有匹配的更新记录" : "暂无可读取的更新记录",
                  query ? "No matching changes" : "No readable changelog records",
                )}
              </h3>
              <p>
                {text(
                  locale,
                  query ? "请使用其他版本号或关键词。" : "本地文档不可用，请重新加载。",
                  query
                    ? "Try another version or keyword."
                    : "Local documents are unavailable. Reload to try again.",
                )}
              </p>
              {query ? (
                <button className="btn btn--secondary" type="button" onClick={() => setQuery("")}>
                  {text(locale, "清除搜索", "Clear search")}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
