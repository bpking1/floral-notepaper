import { describe, expect, it } from "vitest";
import { findMatchRange, splitHighlightSegments, splitSearchTerms } from "./remoteSearch";

describe("splitSearchTerms", () => {
  it("splits whitespace, lowercases, and deduplicates while preserving order", () => {
    expect(splitSearchTerms("  React\t笔记   react  TODO  ")).toEqual(["react", "笔记", "todo"]);
    expect(splitSearchTerms("   ")).toEqual([]);
  });
});

describe("splitHighlightSegments", () => {
  it("highlights case-insensitive Chinese and English terms while keeping original case", () => {
    expect(splitHighlightSegments("今天学习 React 和 TypeScript", "react 今天")).toEqual([
      { text: "今天", matched: true },
      { text: "学习 ", matched: false },
      { text: "React", matched: true },
      { text: " 和 TypeScript", matched: false },
    ]);
  });

  it("prefers longer overlapping terms and merges adjacent matches", () => {
    expect(splitHighlightSegments("ReactJS abbc", "re reactjs ab bc")).toEqual([
      { text: "ReactJS", matched: true },
      { text: " ", matched: false },
      { text: "abbc", matched: true },
    ]);
  });

  it("escapes regex metacharacters safely", () => {
    expect(splitHighlightSegments("Learn C++ [todo] (a+b)", "c++ [todo] (a+b)")).toEqual([
      { text: "Learn ", matched: false },
      { text: "C++", matched: true },
      { text: " ", matched: false },
      { text: "[todo]", matched: true },
      { text: " ", matched: false },
      { text: "(a+b)", matched: true },
    ]);
  });

  it("handles empty text or empty query", () => {
    expect(splitHighlightSegments("", "react")).toEqual([]);
    expect(splitHighlightSegments("hello", "   ")).toEqual([{ text: "hello", matched: false }]);
  });
});

describe("findMatchRange", () => {
  it("selects on the preferred 1-based line for both LF and CRLF content", () => {
    const lf = "first line foo\nsecond line\nthird line foo bar";
    const rangeLf = findMatchRange(lf, { line: 3, query: "Foo Bar" });
    expect(rangeLf).toEqual({
      start: lf.lastIndexOf("foo bar"),
      end: lf.lastIndexOf("foo bar") + 7,
    });

    const crlf = "first line foo\r\nsecond line\r\nthird line foo bar";
    const rangeCrlf = findMatchRange(crlf, { line: 3, query: "foo bar" });
    expect(rangeCrlf).toEqual({
      start: crlf.lastIndexOf("foo bar"),
      end: crlf.lastIndexOf("foo bar") + 7,
    });
    expect(crlf.slice(rangeCrlf!.start, rangeCrlf!.end)).toBe("foo bar");
  });

  it("selects the matched term on the preferred line even when full phrase is non-contiguous", () => {
    const content = "alpha only\nbeta and gamma here";
    const range = findMatchRange(content, { line: 2, query: "alpha gamma" });
    expect(range).toBeTruthy();
    expect(content.slice(range!.start, range!.end)).toBe("gamma");
  });

  it("falls back to full content when the preferred line changed or is out of range", () => {
    const content = "line one\nline two\nline three needle";
    const editedLine = findMatchRange(content, { line: 1, query: "needle" });
    expect(editedLine).toBeTruthy();
    expect(content.slice(editedLine!.start, editedLine!.end)).toBe("needle");

    const outOfRange = findMatchRange(content, { line: 99, query: "needle" });
    expect(outOfRange).toBeTruthy();
    expect(content.slice(outOfRange!.start, outOfRange!.end)).toBe("needle");
  });

  it("returns line start when query only matched the path and line is valid, or null for line 0", () => {
    const content = "first line\nsecond line";
    expect(findMatchRange(content, { line: 2, query: "filename-only" })).toEqual({
      start: 11,
      end: 11,
    });
    expect(findMatchRange(content, { line: 0, query: "filename-only" })).toBeNull();
    expect(findMatchRange("", { line: 1, query: "a" })).toBeNull();
  });
});
