const assert = require("node:assert/strict");
const test = require("node:test");
const { scanFrame } = require("../scanner.js");

class FakeElement {
  constructor(attributes, options) {
    this.attributes = attributes || {};
    this.id = (options && options.id) || "";
    this.name = (options && options.name) || "";
    this.value = (options && options.value) || "";
    this.textContent = (options && options.textContent) || "";
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }
}

class FakeDocument {
  constructor(config) {
    this.title = config.title || "";
    this.scripts = (config.scripts || []).map((textContent) => ({ textContent }));
    this.elements = config.elements || {};
  }

  querySelectorAll(selector) {
    return this.elements[selector] || [];
  }
}

function withDom(config, pageUrl, run) {
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  const previousPerformance = globalThis.performance;
  globalThis.document = new FakeDocument(config);
  globalThis.location = { href: pageUrl };
  globalThis.performance = {
    getEntriesByType() {
      return (config.resources || []).map((name) => ({ name }));
    }
  };
  try {
    return run();
  } finally {
    globalThis.document = previousDocument;
    globalThis.location = previousLocation;
    globalThis.performance = previousPerformance;
  }
}

test("resolves a Chaoxing download provider from viewer configuration", () => {
  const config = {
    title: "课程播放器",
    scripts: [
      "window.__CONFIG__ = {\"download\": \"https:\\/\\/d0.cldisk.com\\/download\\/object-7?at_=token\\u0026fn=media\", \"suffix\": \"pptx\", \"objectId\": \"object-7\"};"
    ],
    elements: {
      input: [
        new FakeElement({}, { id: "fileInfoNameInput", value: "复习课.pptx" })
      ],
      "iframe[src]": [
        new FakeElement({ src: "https://pan-yz.chaoxing.com/screen/v2/file_object-7" })
      ]
    }
  };

  const result = withDom(
    config,
    "https://example.edu/course/chapter-1",
    () => scanFrame()
  );

  assert.equal(result.candidates.length, 1);
  assert.equal(
    result.candidates[0].url,
    "https://d0.cldisk.com/download/object-7?at_=token&fn=media"
  );
  assert.equal(result.candidates[0].filename, "复习课.pptx");
  assert.equal(result.candidates[0].extension, "pptx");
  assert.ok(result.candidates[0].score >= 90);
});

test("unpacks a PDF.js file parameter without treating the viewer as the file", () => {
  const viewer =
    "https://viewer.example/web/viewer.html?file=https%3A%2F%2Fcdn.example%2Fbooks%2Fguide.pdf&page=2";
  const config = {
    title: "PDF 阅读器",
    elements: {
      input: [
        new FakeElement({}, { id: "document-name", value: "实验指导.pdf" })
      ],
      "iframe[src]": [new FakeElement({ src: viewer })]
    }
  };

  const result = withDom(config, "https://course.example/view", () => scanFrame());

  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].url, "https://cdn.example/books/guide.pdf");
  assert.equal(result.candidates[0].filename, "实验指导.pdf");
  assert.equal(result.candidates[0].source, "播放器参数");
});

test("keeps blob embeds and extensionless data endpoints", () => {
  const blob = "blob:https://course.example/0a501548-476c-4de1-9d5a-b08a23e29efb";
  const config = {
    elements: {
      "embed[src]": [
        new FakeElement({
          src: blob,
          type: "application/pdf",
          "data-filename": "内嵌讲义.pdf"
        })
      ],
      "[data-url], [data-file-url], [data-download-url], [data-src]": [
        new FakeElement({
          "data-download-url": "/api/document/42",
          "data-file-name": "第三章作业.pptx"
        })
      ]
    }
  };

  const result = withDom(
    config,
    "https://course.example/player?id=42",
    () => scanFrame()
  );

  assert.equal(result.candidates.length, 2);
  assert.ok(result.candidates.some((item) => item.url === blob && item.extension === "pdf"));
  assert.ok(
    result.candidates.some(
      (item) =>
        item.url === "https://course.example/api/document/42" &&
        item.filename === "第三章作业.pptx"
    )
  );
});

test("finds direct document links and ignores unrelated page resources", () => {
  const config = {
    elements: {
      "a[href]": [
        new FakeElement(
          { href: "/assets/final-review.pdf", download: "期末复习.pdf" },
          { textContent: "期中试卷" }
        ),
        new FakeElement({ href: "/about" }, { textContent: "关于课程" })
      ]
    },
    resources: [
      "https://course.example/assets/app.js",
      "https://course.example/assets/attachment.pptx"
    ]
  };

  const result = withDom(config, "https://course.example/home", () => scanFrame());

  assert.deepEqual(
    result.candidates.map((item) => item.filename).sort(),
    ["期末复习.pdf", "attachment.pptx"].sort()
  );
  assert.ok(result.candidates.every((item) => !item.url.includes("/about")));
});
