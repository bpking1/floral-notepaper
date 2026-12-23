package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSoftwareSync(t *testing.T) { testManifestSync(t, softwareFile) }
func TestDockerSync(t *testing.T)   { testManifestSync(t, dockerFile) }
func testManifestSync(t *testing.T, file string) {
	_, dir, h := fixture(t)
	route := "/v1/" + file
	const original = "# 常用工具\r\nReadest gh:readest/readest +阅读 | 备用\r\n"
	const edited = original + "Git wg:Git.Git +开发\r\n"
	request := func(method, target, body, match, none string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, target, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+testToken)
		if match != "" {
			r.Header.Set("If-Match", match)
		}
		if none != "" {
			r.Header.Set("If-None-Match", none)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, target, w.Code, want, w.Body)
		}
		return w
	}
	for _, method := range []string{"GET", "PUT"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, route, nil))
		if w.Code != 401 {
			t.Fatalf("%s without token: %d", method, w.Code)
		}
	}
	request("GET", route, "", "", "", 404)
	request("PUT", route, original, "", "", 428)
	request("PUT", route, "\xff", "", "*", 422)
	request("PUT", route, strings.Repeat("x", maxFileSize+1), "", "*", 413)
	created := request("PUT", route+"?path=other.txt", original, "", "*", 200)
	rev := created.Header().Get("ETag")
	if rev != version([]byte(original)) {
		t.Fatalf("unexpected ETag %q", rev)
	}
	if _, err := os.Stat(filepath.Join(dir, "other.txt")); !os.IsNotExist(err) {
		t.Fatal("query parameter redirected the write")
	}
	got := request("GET", route, "", "", "", 200)
	if got.Header().Get("Content-Type") != "text/plain; charset=utf-8" || got.Body.String() != original || got.Header().Get("ETag") != rev {
		t.Fatal("plain text round trip failed")
	}
	if w := request("GET", route, "", "", rev, 304); w.Body.Len() != 0 || w.Header().Get("ETag") != rev {
		t.Fatal("invalid conditional GET response")
	}
	request("PUT", route, edited, "", "*", 412)
	next := request("PUT", route, edited, rev, "", 200).Header().Get("ETag")
	if next != version([]byte(edited)) {
		t.Fatal("expected new revision")
	}
	request("PUT", route, edited, rev, "", 200)
	request("PUT", route, original, rev, "", 412)
	if err := os.WriteFile(filepath.Join(dir, file), []byte("external edit"), 0600); err != nil {
		t.Fatal(err)
	}
	request("PUT", route, original, next, "", 412)
	if w := request("GET", route, "", "", next, 200); w.Body.String() != "external edit" {
		t.Fatal("external edit lost")
	}
	request("DELETE", route, "", "", "", 405)
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		request(method, "/v1/file?path="+file, original, next, "", 400)
	}
	for _, target := range []string{"/v1/files", "/v1/search?q=external"} {
		if w := request("GET", target, "", "", "", 200); strings.Contains(w.Body.String(), file) {
			t.Fatalf("manifest leaked into %s", target)
		}
	}
}

func TestSoftwareSymlink(t *testing.T) { testManifestSymlink(t, softwareFile) }
func TestDockerSymlink(t *testing.T)   { testManifestSymlink(t, dockerFile) }
func testManifestSymlink(t *testing.T, file string) {
	_, dir, h := fixture(t)
	if err := os.WriteFile(filepath.Join(dir, "note.md"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("note.md", filepath.Join(dir, file)); err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"GET", "PUT"} {
		r := httptest.NewRequest(method, "/v1/"+file, strings.NewReader("overwrite"))
		r.Header.Set("Authorization", "Bearer "+testToken)
		r.Header.Set("If-Match", version([]byte("keep")))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s symlink: %d", method, w.Code)
		}
	}
}
