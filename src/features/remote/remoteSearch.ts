export interface RemoteOpenTarget {
  line?: number;
  query?: string;
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;

/** Splits a query into unique, lowercased whitespace-delimited search terms. */
export function splitSearchTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.trim().toLowerCase().split(/\s+/)) {
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    terms.push(raw);
  }
  return terms;
}

/** Splits `text` into matched/unmatched segments for safe inline highlighting. */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const terms = splitSearchTerms(query);
  if (terms.length === 0) return [{ text, matched: false }];

  const escaped = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(REGEX_META_RE, "\\$&"));
  const regex = new RegExp(escaped.join("|"), "gi");

  const segments: HighlightSegment[] = [];
  let lastIndex = 0;

  for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
    const matchedText = match[0];
    if (!matchedText) break;
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), matched: false });
    }
    const prev = segments[segments.length - 1];
    if (prev?.matched && match.index === lastIndex) {
      prev.text += matchedText;
    } else {
      segments.push({ text: matchedText, matched: true });
    }
    lastIndex = match.index + matchedText.length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), matched: false });
  }

  return segments.length > 0 ? segments : [{ text, matched: false }];
}

function getLineBounds(content: string, lineNumber: number): { start: number; end: number } | null {
  if (!Number.isInteger(lineNumber) || lineNumber < 1) return null;
  let line = 1;
  let start = 0;
  while (line < lineNumber) {
    const nl = content.indexOf("\n", start);
    if (nl < 0) return null;
    start = nl + 1;
    line++;
  }
  const nl = content.indexOf("\n", start);
  let end = nl >= 0 ? nl : content.length;
  if (end > start && content[end - 1] === "\r") {
    end--;
  }
  return { start, end };
}

function findEarliestMatchInSlice(
  slice: string,
  trimmedQuery: string,
  terms: string[],
): { start: number; end: number } | null {
  const lowerSlice = slice.toLowerCase();
  const lowerFull = trimmedQuery.toLowerCase();
  if (lowerFull) {
    const fullIdx = lowerSlice.indexOf(lowerFull);
    if (fullIdx >= 0) {
      const len = lowerFull.length === trimmedQuery.length ? trimmedQuery.length : lowerFull.length;
      return { start: fullIdx, end: fullIdx + len };
    }
  }

  let bestIdx = -1;
  let bestLen = 0;
  for (const term of terms) {
    const idx = lowerSlice.indexOf(term);
    if (idx >= 0 && (bestIdx < 0 || idx < bestIdx || (idx === bestIdx && term.length > bestLen))) {
      bestIdx = idx;
      bestLen = term.length;
    }
  }

  return bestIdx >= 0 ? { start: bestIdx, end: bestIdx + bestLen } : null;
}

/** Finds the character range in `content` to select when opening a search hit. */
export function findMatchRange(
  content: string,
  target?: RemoteOpenTarget,
): { start: number; end: number } | null {
  if (!content || !target) return null;
  const trimmedQuery = (target.query ?? "").trim();
  const terms = splitSearchTerms(trimmedQuery);
  const lineBounds = target.line && target.line >= 1 ? getLineBounds(content, target.line) : null;

  if (lineBounds && trimmedQuery) {
    const slice = content.slice(lineBounds.start, lineBounds.end);
    const hit = findEarliestMatchInSlice(slice, trimmedQuery, terms);
    if (hit) {
      return { start: lineBounds.start + hit.start, end: lineBounds.start + hit.end };
    }
  }

  if (trimmedQuery) {
    const hit = findEarliestMatchInSlice(content, trimmedQuery, terms);
    if (hit) return hit;
  }

  if (lineBounds) {
    return { start: lineBounds.start, end: lineBounds.start };
  }

  return null;
}

/** Scrolls `textarea` so the character at `offset` sits roughly in the upper third. */
export function scrollTextareaToOffset(textarea: HTMLTextAreaElement, offset: number): void {
  const clamped = Math.max(0, Math.min(offset, textarea.value.length));
  const style = window.getComputedStyle(textarea);
  const lineHeightRaw = Number.parseFloat(style.lineHeight);
  const fontSizeRaw = Number.parseFloat(style.fontSize) || 14;
  const lineHeight = Number.isFinite(lineHeightRaw) ? lineHeightRaw : fontSizeRaw * 1.6;

  if (textarea.clientWidth <= 0 || !document.body) {
    const lineIndex = textarea.value.slice(0, clamped).split("\n").length - 1;
    textarea.scrollTop = Math.max(0, lineIndex * lineHeight - textarea.clientHeight / 3);
    return;
  }

  const mirror = document.createElement("div");
  mirror.style.position = "fixed";
  mirror.style.top = "-9999px";
  mirror.style.left = "-9999px";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.boxSizing = "border-box";
  mirror.style.width = `${textarea.clientWidth}px`;
  mirror.style.paddingTop = style.paddingTop;
  mirror.style.paddingRight = style.paddingRight;
  mirror.style.paddingBottom = style.paddingBottom;
  mirror.style.paddingLeft = style.paddingLeft;
  mirror.style.borderTopWidth = "0px";
  mirror.style.borderRightWidth = "0px";
  mirror.style.borderBottomWidth = "0px";
  mirror.style.borderLeftWidth = "0px";
  mirror.style.fontFamily = style.fontFamily;
  mirror.style.fontSize = style.fontSize;
  mirror.style.fontWeight = style.fontWeight;
  mirror.style.fontStyle = style.fontStyle;
  mirror.style.lineHeight = style.lineHeight;
  mirror.style.letterSpacing = style.letterSpacing;
  mirror.style.tabSize = style.tabSize;
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.wordWrap = "break-word";
  mirror.style.overflowWrap = "break-word";

  mirror.textContent = textarea.value.slice(0, clamped);
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);

  const markerTop = marker.offsetTop;
  mirror.remove();

  textarea.scrollTop = Math.max(0, markerTop - textarea.clientHeight / 3);
}
