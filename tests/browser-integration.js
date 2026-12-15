const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const workspace = path.resolve(root, "..");
const profile = path.join(__dirname, ".edge-profile");
const downloads = path.join(__dirname, ".edge-downloads");
const screenshots = path.join(__dirname, "screenshots");
const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function safeRemove(target) {
  const resolved = path.resolve(target);
  if (!resolved.startsWith(workspace + path.sep)) {
    throw new Error("Refusing to remove a path outside the workspace: " + resolved);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

function requestJson(url, method) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: method || "GET" }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(new Error("Invalid CDP response: " + body));
        }
      });
    });
    request.on("error", reject);
    request.end();
  });
}

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new CdpClient(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error("CDP socket failed: " + url)), {
        once: true
      });
    });
  }

  send(method, params) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }

  async evaluate(expression) {
    const response = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.text || "Page evaluation failed");
    }
    return response.result.value;
  }

  close() {
    this.socket.close();
  }
}

function createFixtureServer() {
  let baseUrl = "";
  const pdfBytes = Buffer.from("%PDF-1.4\n% local extension test\n%%%%EOF\n", "ascii");
  const pptxBytes = Buffer.from("PK\\x03\\x04local-extension-test", "ascii");

  const server = http.createServer((request, response) => {
    const url = new URL(request.url, baseUrl);
    if (url.pathname === "/fixture.html") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html>
        <meta charset="utf-8">
        <title>本地文档测试页</title>
        <a href="/files/direct.pdf" download="直接下载.pdf">直接链接</a>
        <div data-download-url="/api/document/42" data-file-name="内嵌讲义.pptx"></div>
        <iframe src="/pdfjs.html?file=%2Ffiles%2Fembedded.pdf"></iframe>
        <iframe src="/chaoxing.html"></iframe>
        <iframe src="/blob.html"></iframe>`);
      return;
    }
    if (url.pathname === "/chaoxing.html") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html>
        <input id="fileInfoNameInput" value="复习课.pptx" type="hidden">
        <script>
          window.__PLAYER__ = {"download": "/api/chaoxing?id=abc&fn=file", "suffix": "pptx", "objectId": "abc"};
        </script>`);
      return;
    }
    if (url.pathname === "/blob.html") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html>
        <script>
          const bytes = new TextEncoder().encode("%PDF-1.4\\n% blob test\\n%%%%EOF");
          const url = URL.createObjectURL(new Blob([bytes], {type: "application/pdf"}));
          const embed = document.createElement("embed");
          embed.type = "application/pdf";
          embed.src = url;
          embed.dataset.filename = "Blob讲义.pdf";
          document.documentElement.appendChild(embed);
        </script>`);
      return;
    }
    if (url.pathname === "/pdfjs.html" || url.pathname === "/") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end("<!doctype html><title>PDF.js</title>");
      return;
    }
    if (
      url.pathname === "/files/direct.pdf" ||
      url.pathname === "/files/embedded.pdf"
    ) {
      response.setHeader("Content-Type", "application/pdf");
      response.end(pdfBytes);
      return;
    }
    if (
      url.pathname === "/api/chaoxing" ||
      url.pathname === "/api/document/42"
    ) {
      response.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
      );
      response.end(pptxBytes);
      return;
    }
    response.statusCode = 404;
    response.end("Not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      baseUrl = `http://127.0.0.1:${address.port}`;
      resolve({ server, baseUrl });
    });
  });
}

async function waitFor(description, callback, timeout) {
  const deadline = Date.now() + (timeout || 15000);
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await callback();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(
    "Timed out waiting for " + description + (lastError ? ": " + lastError.message : "")
  );
}

async function capture(cdp, filename, height) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 392,
    height,
    deviceScaleFactor: 1,
    mobile: false
  });
  await sleep(120);
  const metrics = await cdp.evaluate(
    "({width: document.documentElement.scrollWidth, height: Math.min(600, document.documentElement.scrollHeight)})"
  );
  const image = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    clip: {
      x: 0,
      y: 0,
      width: Math.max(392, metrics.width),
      height: Math.max(260, metrics.height),
      scale: 1
    }
  });
  fs.writeFileSync(path.join(screenshots, filename), Buffer.from(image.data, "base64"));
}

function listFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(target));
    else files.push(target);
  }
  return files;
}

(async () => {
  safeRemove(profile);
  safeRemove(downloads);
  fs.mkdirSync(screenshots, { recursive: true });
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  fs.writeFileSync(
    path.join(profile, "Default", "Preferences"),
    JSON.stringify({
      download: {
        default_directory: downloads,
        prompt_for_download: false,
        directory_upgrade: true
      },
      savefile: {
        default_directory: downloads
      },
      profile: {
        default_content_setting_values: {
          automatic_downloads: 1
        }
      }
    })
  );

  const fixture = await createFixtureServer();
  const debugPort = 9333 + Math.floor(Math.random() * 300);
  const edge = spawn(
    edgePath,
    [
      "--disable-gpu",
      "--window-position=-32000,-32000",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-component-update",
      "--remote-debugging-port=" + debugPort,
      "--user-data-dir=" + profile,
      "--disable-extensions-except=" + root,
      "--load-extension=" + root,
      "about:blank"
    ],
    { stdio: "ignore", windowsHide: true }
  );

  try {
    const cdpBase = "http://127.0.0.1:" + debugPort;
    await waitFor("Edge DevTools", () => requestJson(cdpBase + "/json/version"), 20000);

    const extensionId = await waitFor(
      "unpacked extension service worker",
      async () => {
        const targets = await requestJson(cdpBase + "/json/list");
        const workers = targets.filter(
          (target) =>
            target.type === "service_worker" &&
            String(target.url).startsWith("chrome-extension://")
        );
        for (const worker of workers) {
          let workerCdp;
          try {
            workerCdp = await CdpClient.connect(worker.webSocketDebuggerUrl);
            const name = await workerCdp.evaluate("chrome.runtime.getManifest().name");
            workerCdp.close();
            if (name === "网页文档下载器") return new URL(worker.url).hostname;
          } catch (error) {
            if (workerCdp) workerCdp.close();
          }
        }
        return null;
      },
      20000
    );

    const fixtureTarget = await requestJson(
      cdpBase + "/json/new?" + encodeURIComponent(fixture.baseUrl + "/fixture.html"),
      "PUT"
    );
    const fixtureCdp = await CdpClient.connect(fixtureTarget.webSocketDebuggerUrl);
    await fixtureCdp.send("Runtime.enable");
    await waitFor("fixture frame resources", async () => {
      return fixtureCdp.evaluate(
        "document.readyState === 'complete' && document.querySelectorAll('iframe').length === 3"
      );
    });
    await waitFor("blob embed", async () => {
      return fixtureCdp.evaluate(
        "Boolean(document.querySelector('iframe[src=\"/blob.html\"]')?.contentDocument?.querySelector('embed[src^=\"blob:\"]'))"
      );
    });

    const extensionTargetPage = await requestJson(
      cdpBase +
        "/json/new?" +
        encodeURIComponent(`chrome-extension://${extensionId}/popup.html?preview`),
      "PUT"
    );
    const extensionCdp = await CdpClient.connect(extensionTargetPage.webSocketDebuggerUrl);
    await extensionCdp.send("Runtime.enable");
    await extensionCdp.send("Page.enable");
    try {
      await waitFor("preview popup", () =>
        extensionCdp.evaluate(
          "document.readyState === 'complete' && document.querySelectorAll('.document-card').length === 3"
        )
      );
    } catch (error) {
      const diagnostic = await extensionCdp.evaluate(`({
        href: location.href,
        title: document.title,
        readyState: document.readyState,
        cards: document.querySelectorAll(".document-card").length,
        body: document.body && document.body.innerText.slice(0, 500),
        stateType: typeof state
      })`);
      throw new Error(error.message + "\nPopup diagnostic: " + JSON.stringify(diagnostic, null, 2));
    }

    await capture(extensionCdp, "popup-list.png", 600);
    await extensionCdp.evaluate(
      "state.candidates = []; state.downloaded.clear(); state.scanning = false; updateSummary(); renderEmpty();"
    );
    await capture(extensionCdp, "popup-empty.png", 600);
    await extensionCdp.evaluate(
      "elements.documentCount.textContent = '0 个文档'; elements.downloadAllButton.disabled = true; renderError('无法访问此页面或其部分框架，请刷新页面后重试。');"
    );
    await capture(extensionCdp, "popup-error.png", 600);

    const scan = await extensionCdp.evaluate(`(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((item) => (item.url || "").includes("${fixture.baseUrl}"));
      if (!tab) throw new Error("Fixture tab not found");
      const result = await chrome.runtime.sendMessage({type: "SCAN_TAB", tabId: tab.id});
      return {tabId: tab.id, result};
    })()`);

    process.stderr.write(
      "Scanned candidates: " +
        scan.result.candidates.map((candidate) => candidate.filename).join(", ") +
        "\n"
    );
    assert.equal(scan.result.error, undefined);
    assert.equal(scan.result.candidates.length, 5);
    const byFilename = new Map(
      scan.result.candidates.map((candidate) => [candidate.filename, candidate])
    );
    for (const filename of [
      "直接下载.pdf",
      "embedded.pdf",
      "复习课.pptx",
      "内嵌讲义.pptx",
      "Blob讲义.pdf"
    ]) {
      assert.ok(byFilename.has(filename), "Missing scanned file: " + filename);
    }

    for (const filename of ["直接下载.pdf", "embedded.pdf", "复习课.pptx", "内嵌讲义.pptx"]) {
      const result = await extensionCdp.evaluate(
        `chrome.runtime.sendMessage(${JSON.stringify({
          type: "DOWNLOAD_DOCUMENT",
          tabId: scan.tabId,
          candidate: null
        }).replace('"candidate":null', '"candidate":' + JSON.stringify(byFilename.get(filename)) + "")})`
      );
      assert.equal(result.ok, true, "Download failed for " + filename + ": " + result.message);
    }

    const blobResult = await extensionCdp.evaluate(
      `chrome.runtime.sendMessage(${JSON.stringify({
        type: "DOWNLOAD_DOCUMENT",
        tabId: scan.tabId,
        candidate: null
      }).replace('"candidate":null', '"candidate":' + JSON.stringify(byFilename.get("Blob讲义.pdf")) + "")})`
    );
    assert.equal(blobResult.ok, true, "Blob download failed: " + blobResult.message);

    let downloadedFiles;
    try {
      downloadedFiles = await waitFor(
        "all five browser downloads",
        () => {
          const files = listFiles(downloads);
          const completed = files.filter((file) => /\.(pdf|pptx)$/i.test(file));
          const hasPartial = files.some((file) => /\.crdownload$/i.test(file));
          return completed.length >= 5 && !hasPartial ? completed : null;
        },
        15000
      );
    } catch (error) {
      const downloadItems = await extensionCdp.evaluate(
        "chrome.downloads.search({}).then((items) => items.map(({filename, state, error, bytesReceived, totalBytes}) => ({filename, state, error, bytesReceived, totalBytes})))"
      );
      throw new Error(
        error.message +
          "\nFiles: " +
          JSON.stringify(listFiles(downloads).map((file) => path.basename(file))) +
          "\nChrome downloads: " +
          JSON.stringify(downloadItems, null, 2)
      );
    }
    const downloadedNames = downloadedFiles.map((file) => path.basename(file)).sort();
    assert.deepEqual(downloadedNames, [
      "Blob讲义.pdf",
      "embedded.pdf",
      "内嵌讲义.pptx",
      "复习课.pptx",
      "直接下载.pdf"
    ].sort());
    assert.equal(
      fs.readFileSync(downloadedFiles.find((file) => file.endsWith("直接下载.pdf"))).subarray(0, 4).toString(),
      "%PDF"
    );

    fixtureCdp.close();
    extensionCdp.close();
    process.stdout.write(
      JSON.stringify(
        {
          extensionId,
          frameCount: scan.result.frameCount,
          candidates: scan.result.candidates.map((candidate) => ({
            filename: candidate.filename,
            source: candidate.sources,
            protocol: new URL(candidate.url).protocol
          })),
          downloadedFiles: downloadedNames,
          screenshots: fs.readdirSync(screenshots).filter((name) => name.startsWith("popup-"))
        },
        null,
        2
      ) + "\n"
    );
  } finally {
    fixture.server.close();
    if (edge.pid) {
      spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true
      });
    }
    await sleep(500);
    safeRemove(profile);
    safeRemove(downloads);
  }
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
