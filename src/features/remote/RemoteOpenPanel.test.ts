import { describe, expect, it } from "vitest";
import { parseRemoteListing, parseRemoteSearchResponse } from "./api";
import { filterRemoteFiles } from "./RemoteOpenPanel";

describe("filterRemoteFiles", () => {
  const files = ["日记/2026/09-28.md", "日记/2025/09-01.md", "项目/Notes.md"].map((path) => ({
    path,
    modified: 1790000000,
  }));
  const paths = (query: string) => filterRemoteFiles(files, query).map((file) => file.path);

  it("matches every term anywhere in the path, ignoring case", () => {
    expect(paths("日记 2026")).toEqual(["日记/2026/09-28.md"]);
    expect(paths("notes")).toEqual(["项目/Notes.md"]);
    expect(paths("  ")).toHaveLength(3);
    expect(paths("日记 missing")).toEqual([]);
  });
});

describe("parseRemoteListing", () => {
  it("accepts current, older and malformed server responses without throwing", () => {
    expect(
      parseRemoteListing({
        files: [
          { path: "a.md", modified: 1790000000 },
          { path: "b.md", modified: "2026-09-28T06:32:00Z" },
          "c.md",
          { path: "d.md", modified: "not a date" },
          { modified: 1 },
          null,
          42,
        ],
        truncated: true,
      }),
    ).toEqual({
      files: [
        { path: "a.md", modified: 1790000000 },
        { path: "b.md", modified: Date.parse("2026-09-28T06:32:00Z") / 1000 },
        { path: "c.md", modified: 0 },
        { path: "d.md", modified: 0 },
      ],
      truncated: true,
    });
    expect(parseRemoteListing(null)).toEqual({ files: [], truncated: false });
    expect(parseRemoteListing({ files: "x" })).toEqual({ files: [], truncated: false });
  });
});

describe("parseRemoteSearchResponse", () => {
  it("accepts valid, partial, and malformed search payloads without throwing", () => {
    expect(
      parseRemoteSearchResponse({
        results: [
          {
            path: "日记/2026-09-28.md",
            modified: 1790000000,
            line: 12,
            snippet: "讨论了全文搜索方案",
            matchCount: 2,
          },
          {
            path: "b.md",
            modified: "2026-09-28T06:32:00Z",
            line: -3,
            snippet: 123,
            matchCount: 4.9,
          },
          { path: "", modified: 1, line: 1, snippet: "skip", matchCount: 1 },
          { line: 2, snippet: "missing path" },
          null,
          "bad",
        ],
        truncated: true,
      }),
    ).toEqual({
      results: [
        {
          path: "日记/2026-09-28.md",
          modified: 1790000000,
          line: 12,
          snippet: "讨论了全文搜索方案",
          matchCount: 2,
        },
        {
          path: "b.md",
          modified: Date.parse("2026-09-28T06:32:00Z") / 1000,
          line: 0,
          snippet: "",
          matchCount: 4,
        },
      ],
      truncated: true,
    });

    expect(parseRemoteSearchResponse(null)).toEqual({ results: [], truncated: false });
    expect(parseRemoteSearchResponse({ results: "invalid" })).toEqual({
      results: [],
      truncated: false,
    });
  });
});
