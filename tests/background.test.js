const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadBackground() {
  const requests = [];
  const context = vm.createContext({
    URL,
    console,
    chrome: {
      runtime: {
        onMessage: {
          addListener() {}
        }
      },
      downloads: {
        async download(options) {
          requests.push(options);
          return requests.length;
        }
      },
      tabs: {},
      scripting: {}
    }
  });
  context.importScripts = (filename) => {
    const source = fs.readFileSync(path.join(__dirname, "..", filename), "utf8");
    vm.runInContext(source, context, { filename });
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  vm.runInContext(source, context, { filename: "background.js" });
  return { context, requests };
}

test("sanitizes unsafe filenames and keeps the document extension", () => {
  const { context } = loadBackground();
  assert.equal(context.sanitizeFilename("../../期中:复习?.PDF", "pdf"), "..-..-期中-复习-.PDF");
  assert.equal(context.sanitizeFilename("NUL", "pptx"), "NUL_.pptx");
  assert.equal(context.sanitizeFilename("讲义", "ppt"), "讲义.ppt");
});

test("merges duplicate URLs, rejects unsafe protocols, and keeps the strongest name", () => {
  const { context } = loadBackground();
  const candidates = context.mergeCandidates([
    {
      frameId: 2,
      result: {
        pageUrl: "https://viewer.example/frame",
        candidates: [
          {
            url: "https://files.example/get?id=7#page=3",
            filename: "下载文档.pdf",
            extension: "pdf",
            source: "页面链接",
            score: 62
          },
          {
            url: "javascript:alert(1)",
            filename: "bad.pdf",
            extension: "pdf",
            score: 99
          }
        ]
      }
    },
    {
      frameId: 4,
      result: {
        pageUrl: "https://viewer.example/player",
        candidates: [
          {
            url: "https://files.example/get?id=7",
            filename: "课程讲义.pdf",
            extension: "pdf",
            source: "页面配置",
            score: 96
          }
        ]
      }
    }
  ]);

  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].filename, "课程讲义.pdf");
  assert.equal(candidates[0].frameId, 2);
  assert.deepEqual(Array.from(candidates[0].sources), ["页面链接", "页面配置"]);
});

test("sends downloads to the document folder with safe Chrome download options", async () => {
  const { context, requests } = loadBackground();
  const result = await context.downloadCandidate(12, {
    url: "https://files.example/path/course.pdf",
    filename: "../课程?.pdf",
    extension: "pdf"
  });

  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].filename, "网页文档/..-课程-.pdf");
  assert.equal(requests[0].conflictAction, "uniquify");
  assert.equal(requests[0].saveAs, false);
});

test("rejects non-downloadable schemes before calling the downloads API", async () => {
  const { context, requests } = loadBackground();
  const result = await context.downloadCandidate(12, {
    url: "file:///C:/secret.pdf",
    filename: "secret.pdf",
    extension: "pdf"
  });

  assert.equal(result.ok, false);
  assert.equal(requests.length, 0);
});

test("recognizes a top-level PDF tab without requiring content-script access", () => {
  const { context } = loadBackground();
  const candidate = context.candidateFromTabUrl(
    "https://files.example/books/%E6%95%B0%E6%8D%AE%E7%BB%93%E6%9E%84.pdf?download=1"
  );

  assert.equal(candidate.filename, "数据结构.pdf");
  assert.equal(candidate.extension, "pdf");
  assert.equal(candidate.source, "标签页地址");
});
