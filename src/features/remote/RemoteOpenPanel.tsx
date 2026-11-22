import { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { NotepadOpenPanel } from "../../components/NotepadOpenPanel";
import { showToast } from "../../components/Toast";
import { useViewportPopupPosition } from "../../components/popupPosition";
import { getErrorMessage } from "../notes/api";
import { formatShortDate } from "../notes/noteUtils";
import type { NoteMetadata } from "../notes/types";
import { openNotepadWindow } from "../windows/api";
import { deleteRemoteFile, getRemoteConfig, searchRemoteFiles } from "./api";
import type { RemoteFileEntry, RemoteSearchHit } from "./api";
import { cachedListing, refreshListing, removeFromListing } from "./remoteListing";
import type { Listing } from "./remoteListing";
import { isRemoteNoteId, remoteFileTitle, remoteNoteId } from "./remoteNotes";
import { splitHighlightSegments } from "./remoteSearch";
import type { RemoteOpenTarget } from "./remoteSearch";
import { useRemoteEnabled } from "./useRemoteEnabled";

type Source = "local" | "remote";
type RemoteSearchMode = "path" | "content";

const SOURCE_KEY = "floral.openPanel.source";
const MAX_VISIBLE = 200;
const CONTENT_SEARCH_DEBOUNCE_MS = 350;
const CONTENT_SEARCH_LIMIT = 50;

function readSource(): Source {
  try {
    return localStorage.getItem(SOURCE_KEY) === "remote" ? "remote" : "local";
  } catch {
    return "local";
  }
}

function shortDate(seconds: number): string {
  return seconds > 0 ? formatShortDate(new Date(seconds * 1000).toISOString()) : "--";
}

/** Every whitespace-separated term must appear in the path, e.g. `日记 09` matches `日记/2026/09-28.md`. */
export function filterRemoteFiles(files: RemoteFileEntry[], query: string): RemoteFileEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return files;
  return files.filter((file) => {
    const path = file.path.toLowerCase();
    return terms.every((term) => path.includes(term));
  });
}

interface OpenPanelProps {
  notes: NoteMetadata[];
  onOpenNote: (noteId: string, target?: RemoteOpenTarget) => void;
}

/** NotepadOpenPanel plus a remote tab when remote notes are enabled. */
export function OpenPanelWithRemote({ notes, onOpenNote }: OpenPanelProps) {
  const { t } = useTranslation();
  const enabled = useRemoteEnabled();
  const [source, setSource] = useState<Source>(readSource);
  // Saving a remote file adds it to the pad's note list; it belongs to the remote tab.
  const localNotes = useMemo(() => notes.filter((note) => !isRemoteNoteId(note.id)), [notes]);

  if (!enabled) return <NotepadOpenPanel notes={localNotes} onOpenNote={onOpenNote} />;

  const choose = (next: Source) => {
    setSource(next);
    try {
      localStorage.setItem(SOURCE_KEY, next);
    } catch {
      // Storage unavailable; the choice just isn't remembered.
    }
  };
  const tabClass = (value: Source) =>
    `px-2.5 py-0.5 text-[11px] rounded-md transition-colors cursor-pointer ${
      source === value
        ? "bg-bamboo-mist/60 text-bamboo font-medium"
        : "text-ink-ghost hover:text-ink-faint"
    }`;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-1 px-3 pt-2 shrink-0">
        <button type="button" className={tabClass("local")} onClick={() => choose("local")}>
          {t("remote.tab.local", { defaultValue: "本地" })}
        </button>
        <button type="button" className={tabClass("remote")} onClick={() => choose("remote")}>
          {t("remote.tab.remote", { defaultValue: "远程" })}
        </button>
      </div>
      {source === "local" ? (
        <NotepadOpenPanel notes={localNotes} onOpenNote={onOpenNote} />
      ) : (
        <RemoteListBoundary>
          <RemoteFileList onOpenNote={onOpenNote} />
        </RemoteListBoundary>
      )}
    </div>
  );
}

// A render error here would otherwise unmount the whole (transparent) note window.
class RemoteListBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: "" };

  static getDerivedStateFromError(error: unknown) {
    return { error: getErrorMessage(error) };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <p className="px-4 py-6 text-center text-[12px] text-ink-ghost break-words">
        {this.state.error}
      </p>
    );
  }
}

interface FileMenu {
  x: number;
  y: number;
  path: string;
  confirmDelete: boolean;
}

// Same icon as the local list's "open in editor" button.
function OpenExternalIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

interface RemoteResultRowProps {
  path: string;
  modified: number;
  hovered: boolean;
  openInNewWindowLabel: string;
  lineBadge?: { line: number; title?: string };
  snippet?: { text: string; query: string };
  onOpen: () => void;
  onOpenNewWindow: () => void;
  onContextMenu: (x: number, y: number) => void;
  onHoverChange: (hovered: boolean) => void;
}

function RemoteResultRow({
  path,
  modified,
  hovered,
  openInNewWindowLabel,
  lineBadge,
  snippet,
  onOpen,
  onOpenNewWindow,
  onContextMenu,
  onHoverChange,
}: RemoteResultRowProps) {
  const slash = path.lastIndexOf("/");
  return (
    <button
      type="button"
      onClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu(event.clientX, event.clientY);
      }}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      title={path}
      className="w-full text-left px-3.5 py-3 rounded-xl transition-all duration-200 cursor-pointer group hover:bg-paper-warm/70"
    >
      <div className="flex items-center justify-between mb-0.5">
        <span className="text-[13px] font-display font-medium text-ink-soft group-hover:text-ink transition-colors truncate pr-2">
          {remoteFileTitle(path)}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            role="button"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              onOpenNewWindow();
            }}
            className="w-6 h-6 flex items-center justify-center rounded-md text-ink-ghost hover:text-bamboo hover:bg-bamboo-mist/50 transition-all duration-200 opacity-0 group-hover:opacity-100 cursor-pointer"
            title={openInNewWindowLabel}
          >
            <OpenExternalIcon />
          </span>
          {lineBadge && lineBadge.line > 0 && (
            <span
              className="px-1.5 py-0.5 text-[10px] leading-none rounded bg-bamboo-mist/60 text-bamboo font-mono tabular-nums"
              title={lineBadge.title}
            >
              L{lineBadge.line}
            </span>
          )}
          <span className="text-[11px] text-ink-ghost font-mono tabular-nums">
            {shortDate(modified)}
          </span>
        </div>
      </div>
      <p className="text-[12px] text-ink-ghost leading-relaxed line-clamp-1 group-hover:text-ink-faint transition-colors">
        {slash > 0 ? path.slice(0, slash) : "/"}
      </p>
      {snippet && snippet.text && (
        <p className="mt-1 text-[11px] text-ink-faint leading-relaxed line-clamp-2 break-words">
          {splitHighlightSegments(snippet.text, snippet.query).map((seg, idx) =>
            seg.matched ? (
              <mark key={idx} className="bg-bamboo-mist text-bamboo rounded-sm px-0.5 font-medium">
                {seg.text}
              </mark>
            ) : (
              seg.text
            ),
          )}
        </p>
      )}
      {hovered && <div className="mt-1.5 h-px bg-bamboo/10 transition-all duration-300" />}
    </button>
  );
}

// Markup and styles mirror NotepadOpenPanel, so both tabs look the same
// without changing the upstream component.
function RemoteFileList({
  onOpenNote,
}: {
  onOpenNote: (noteId: string, target?: RemoteOpenTarget) => void;
}) {
  const { t } = useTranslation();
  const [listing, setListing] = useState<Listing | null>(cachedListing);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<RemoteSearchMode>("path");
  const [contentHits, setContentHits] = useState<RemoteSearchHit[]>([]);
  const [contentTruncated, setContentTruncated] = useState(false);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState("");
  const [searchedQuery, setSearchedQuery] = useState("");
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<FileMenu | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestSeqRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const listingBaseUrlRef = useRef(listing?.baseUrl ?? "");
  listingBaseUrlRef.current = listing?.baseUrl ?? "";
  const { popupRef: menuRef, popupPosition: menuPosition } = useViewportPopupPosition(
    menu,
    menu?.confirmDelete,
  );

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const runContentSearch = useCallback(
    async (rawQuery: string) => {
      clearDebounce();
      const trimmed = rawQuery.trim();
      if (!trimmed) {
        requestSeqRef.current++;
        setContentHits([]);
        setContentTruncated(false);
        setContentLoading(false);
        setContentError("");
        setSearchedQuery("");
        return;
      }

      const seq = ++requestSeqRef.current;
      setContentLoading(true);
      setContentError("");

      try {
        const baseUrl = listingBaseUrlRef.current || (await getRemoteConfig()).baseUrl;
        if (seq !== requestSeqRef.current) return;
        const res = await searchRemoteFiles(baseUrl, trimmed, CONTENT_SEARCH_LIMIT);
        if (seq !== requestSeqRef.current) return;
        setContentHits(res.results);
        setContentTruncated(res.truncated);
        setContentError("");
        setSearchedQuery(trimmed);
        setContentLoading(false);
      } catch (e) {
        if (seq !== requestSeqRef.current) return;
        setContentHits([]);
        setContentTruncated(false);
        setContentError(getErrorMessage(e));
        setSearchedQuery(trimmed);
        setContentLoading(false);
      }
    },
    [clearDebounce],
  );

  useEffect(() => {
    return () => {
      clearDebounce();
      requestSeqRef.current++;
    };
  }, [clearDebounce]);

  useEffect(() => {
    let cancelled = false;
    void refreshListing()
      .then((next) => {
        if (!cancelled) setListing(next);
      })
      .catch((e) => {
        if (!cancelled) setError(getErrorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const openInNewWindow = (path: string) => {
    void openNotepadWindow(remoteNoteId(path)).catch((e) => showToast(getErrorMessage(e)));
  };

  const openSearchHit = (hit: RemoteSearchHit) => {
    onOpenNote(remoteNoteId(hit.path), {
      line: hit.line,
      query: searchedQuery || query.trim(),
    });
  };

  const switchSearchMode = (next: RemoteSearchMode) => {
    if (next === searchMode) {
      inputRef.current?.focus();
      return;
    }
    clearDebounce();
    requestSeqRef.current++;
    setSearchMode(next);
    setContentError("");
    if (next === "content") {
      if (query.trim()) {
        void runContentSearch(query);
      } else {
        setContentHits([]);
        setContentTruncated(false);
        setContentLoading(false);
        setSearchedQuery("");
      }
    } else {
      setContentLoading(false);
    }
    inputRef.current?.focus();
  };

  const handleQueryChange = (next: string) => {
    setQuery(next);
    if (searchMode !== "content") return;
    clearDebounce();
    setContentError("");
    if (!next.trim()) {
      requestSeqRef.current++;
      setContentHits([]);
      setContentTruncated(false);
      setContentLoading(false);
      setSearchedQuery("");
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runContentSearch(next);
    }, CONTENT_SEARCH_DEBOUNCE_MS);
  };

  const trash = async (path: string) => {
    setMenu(null);
    try {
      const { baseUrl } = listing ?? (await refreshListing());
      const { trashedTo } = await deleteRemoteFile(baseUrl, path);
      setListing(removeFromListing(path));
      setContentHits((prev) => prev.filter((item) => item.path !== path));
      showToast(
        t("remote.deleted", { defaultValue: "已移到服务器回收站：{{path}}", path: trashedTo }),
        "info",
      );
    } catch (e) {
      showToast(getErrorMessage(e));
    }
  };

  const files = listing?.files;
  const matches = useMemo(() => filterRemoteFiles(files ?? [], query), [files, query]);
  const message =
    error ||
    (!files
      ? t("remote.loading", { defaultValue: "正在加载远程文件…" })
      : files.length === 0
        ? t("remote.empty", { defaultValue: "服务器上还没有 Markdown 笔记" })
        : matches.length === 0
          ? t("notepad.search.noResults", { defaultValue: "没有匹配的笔记" })
          : matches.length > MAX_VISIBLE
            ? t("remote.moreResults", {
                defaultValue: "还有 {{count}} 个文件，输入关键词缩小范围",
                count: matches.length - MAX_VISIBLE,
              })
            : listing?.truncated
              ? t("remote.truncated", {
                  defaultValue: "文件过多，只列出最近修改的 {{count}} 个",
                  count: files.length,
                })
              : "");

  const trimmedQuery = query.trim();
  const isContentPendingOrLoading =
    contentLoading || (trimmedQuery.length > 0 && searchedQuery !== trimmedQuery && !contentError);
  const modeButtonClass = (mode: RemoteSearchMode) =>
    `px-2 py-0.5 text-[11px] rounded-md transition-colors cursor-pointer whitespace-nowrap ${
      searchMode === mode
        ? "bg-bamboo-mist/60 text-bamboo font-medium"
        : "text-ink-ghost hover:text-ink-faint"
    }`;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="px-3 pt-2 pb-1.5 shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-paper-warm/60 border border-paper-deep/30">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              className="text-ink-ghost shrink-0"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.35-4.35" />
            </svg>
            <input
              ref={inputRef}
              type="text"
              value={query}
              autoFocus
              onChange={(event) => handleQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.key !== "Enter") return;
                if (searchMode === "path") {
                  if (matches[0]) onOpenNote(remoteNoteId(matches[0].path));
                  return;
                }
                if (!trimmedQuery) return;
                if (
                  searchedQuery === trimmedQuery &&
                  !contentLoading &&
                  !contentError &&
                  contentHits[0]
                ) {
                  openSearchHit(contentHits[0]);
                } else {
                  void runContentSearch(query);
                }
              }}
              placeholder={
                searchMode === "content"
                  ? t("remote.search.contentPlaceholder", { defaultValue: "搜索笔记全文内容…" })
                  : t("remote.search.placeholder", { defaultValue: "搜索路径，如：日记 09" })
              }
              className="flex-1 min-w-0 text-[12px] font-body text-ink placeholder:text-ink-ghost/60 bg-transparent"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  handleQueryChange("");
                  inputRef.current?.focus();
                }}
                className="text-ink-ghost hover:text-ink-faint transition-colors cursor-pointer shrink-0"
                title={t("notepad.search.clear", { defaultValue: "清空搜索" })}
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                >
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
          <div
            role="group"
            aria-label={t("remote.search.modeLabel", { defaultValue: "搜索模式" })}
            className="flex items-center gap-0.5 p-0.5 rounded-lg bg-paper-warm/60 border border-paper-deep/30 shrink-0"
          >
            <button
              type="button"
              aria-pressed={searchMode === "path"}
              className={modeButtonClass("path")}
              onClick={() => switchSearchMode("path")}
            >
              {t("remote.search.modePath", { defaultValue: "路径" })}
            </button>
            <button
              type="button"
              aria-pressed={searchMode === "content"}
              className={modeButtonClass("content")}
              onClick={() => switchSearchMode("content")}
            >
              {t("remote.search.modeContent", { defaultValue: "全文" })}
            </button>
          </div>
        </div>
      </div>

      <div className="p-2 pt-0 flex-1 min-h-0 overflow-y-auto">
        {searchMode === "content" ? (
          !trimmedQuery ? (
            <div className="px-4 py-10 text-center space-y-1">
              <p className="text-[12px] text-ink-ghost">
                {t("remote.search.contentHint", { defaultValue: "输入关键词搜索远程笔记正文" })}
              </p>
              <p className="text-[11px] text-ink-ghost/80">
                {t("remote.search.contentSubHint", {
                  defaultValue: "支持空格分词匹配路径或正文内容",
                })}
              </p>
            </div>
          ) : contentError ? (
            <div className="px-4 py-8 text-center space-y-3">
              <p className="text-[12px] text-red-400 break-words">{contentError}</p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void runContentSearch(query)}
                  className="px-3 py-1 text-[11px] text-cloud bg-bamboo hover:bg-bamboo-light rounded-md transition-colors cursor-pointer"
                >
                  {t("remote.search.retry", { defaultValue: "重试" })}
                </button>
                <button
                  type="button"
                  onClick={() => switchSearchMode("path")}
                  className="px-3 py-1 text-[11px] text-ink-faint hover:text-ink-soft rounded-md bg-paper-warm/80 transition-colors cursor-pointer"
                >
                  {t("remote.search.switchToPath", { defaultValue: "切回路径搜索" })}
                </button>
              </div>
            </div>
          ) : isContentPendingOrLoading && contentHits.length === 0 ? (
            <div className="px-4 py-8 text-center text-[12px] text-ink-ghost">
              {t("remote.search.searching", { defaultValue: "正在搜索全文…" })}
            </div>
          ) : (
            <div className="space-y-0.5">
              {(contentHits.length > 0 || isContentPendingOrLoading) && (
                <div className="flex items-center justify-between px-3.5 py-1 text-[11px] text-ink-ghost">
                  <span>
                    {contentHits.length > 0
                      ? contentTruncated
                        ? t("remote.search.contentTruncated", {
                            defaultValue: "匹配笔记较多，仅展示最近修改的前 {{count}} 篇",
                            count: contentHits.length,
                          })
                        : t("remote.search.contentCount", {
                            defaultValue: "共命中 {{count}} 篇笔记",
                            count: contentHits.length,
                          })
                      : ""}
                  </span>
                  {isContentPendingOrLoading && (
                    <span>{t("remote.search.searchingShort", { defaultValue: "搜索中…" })}</span>
                  )}
                </div>
              )}
              {contentHits.map((hit) => (
                <RemoteResultRow
                  key={hit.path}
                  path={hit.path}
                  modified={hit.modified}
                  hovered={hoveredPath === hit.path}
                  openInNewWindowLabel={t("remote.openInNewWindow", {
                    defaultValue: "在新窗口中打开",
                  })}
                  lineBadge={
                    hit.line > 0
                      ? {
                          line: hit.line,
                          title:
                            hit.matchCount > 0
                              ? t("remote.search.matchCount", {
                                  defaultValue: "命中 {{count}} 处",
                                  count: hit.matchCount,
                                })
                              : undefined,
                        }
                      : undefined
                  }
                  snippet={
                    hit.snippet
                      ? { text: hit.snippet, query: searchedQuery || trimmedQuery }
                      : undefined
                  }
                  onOpen={() => openSearchHit(hit)}
                  onOpenNewWindow={() => openInNewWindow(hit.path)}
                  onContextMenu={(x, y) => setMenu({ x, y, path: hit.path, confirmDelete: false })}
                  onHoverChange={(isHovered) => setHoveredPath(isHovered ? hit.path : null)}
                />
              ))}
              {!isContentPendingOrLoading &&
                searchedQuery === trimmedQuery &&
                contentHits.length === 0 && (
                  <div className="px-4 py-8 text-center text-[12px] text-ink-ghost">
                    {t("remote.search.contentNoResults", {
                      defaultValue: "没有找到包含该关键词的笔记",
                    })}
                  </div>
                )}
            </div>
          )
        ) : (
          <div className="space-y-0.5">
            {matches.slice(0, MAX_VISIBLE).map((file) => (
              <RemoteResultRow
                key={file.path}
                path={file.path}
                modified={file.modified}
                hovered={hoveredPath === file.path}
                openInNewWindowLabel={t("remote.openInNewWindow", {
                  defaultValue: "在新窗口中打开",
                })}
                onOpen={() => onOpenNote(remoteNoteId(file.path))}
                onOpenNewWindow={() => openInNewWindow(file.path)}
                onContextMenu={(x, y) => setMenu({ x, y, path: file.path, confirmDelete: false })}
                onHoverChange={(isHovered) => setHoveredPath(isHovered ? file.path : null)}
              />
            ))}
            {message && (
              <div className="px-4 py-8 text-center text-[12px] text-ink-ghost break-words">
                {message}
              </div>
            )}
          </div>
        )}
      </div>

      {menu && (
        // Styled like the app's context menu (components/ContextMenu).
        <div
          ref={menuRef}
          className="fixed z-[9999] min-w-[152px] py-1.5 bg-cloud/95 backdrop-blur-sm border border-paper-deep/50 rounded-lg overflow-hidden select-none animate-menu-enter"
          style={{ left: menuPosition?.x ?? menu.x, top: menuPosition?.y ?? menu.y }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              openInNewWindow(menu.path);
            }}
            className="w-full flex items-center px-3 py-1.5 text-[12px] font-body transition-colors cursor-pointer text-ink-soft hover:bg-bamboo-mist/60 hover:text-bamboo"
          >
            {t("remote.openInNewWindow", { defaultValue: "在新窗口中打开" })}
          </button>
          <div className="mx-2 my-1 h-px bg-paper-deep/40" />
          <button
            type="button"
            onClick={() =>
              menu.confirmDelete ? void trash(menu.path) : setMenu({ ...menu, confirmDelete: true })
            }
            className="w-full flex items-center px-3 py-1.5 text-[12px] font-body transition-colors cursor-pointer text-red-400 hover:bg-danger-bg hover:text-red-500"
          >
            {menu.confirmDelete
              ? t("remote.confirmDelete", { defaultValue: "确认删除（移到回收站）" })
              : t("remote.delete", { defaultValue: "删除" })}
          </button>
        </div>
      )}
    </div>
  );
}
