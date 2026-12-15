const elements = {
  pageHost: document.getElementById("page-host"),
  rescanButton: document.getElementById("rescan-button"),
  documentCount: document.getElementById("document-count"),
  downloadAllButton: document.getElementById("download-all-button"),
  downloadAllLabel: document.querySelector("#download-all-button span"),
  notice: document.getElementById("notice"),
  noticeIcon: document.getElementById("notice-icon"),
  noticeText: document.getElementById("notice-text"),
  results: document.getElementById("results")
};

const state = {
  tabId: null,
  candidates: [],
  downloaded: new Set(),
  busy: new Set(),
  scanning: false,
  bulkDownloading: false,
  noticeTimer: null,
  preview: new URLSearchParams(location.search).has("preview")
};

const previewResponse = {
  pageTitle: "现代控制理论课程资料",
  pageUrl: "https://course.example.edu/learn/space/8831",
  frameCount: 3,
  candidates: [
    {
      id: "preview-1",
      url: "https://files.example.edu/download/review.pptx",
      filename: "复习课.pptx",
      extension: "pptx",
      sources: ["页面配置", "嵌入框架"],
      frameId: 1
    },
    {
      id: "preview-2",
      url: "https://files.example.edu/files/electronics.pdf",
      filename: "21-电力电子技术知识点总结.pdf",
      extension: "pdf",
      sources: ["嵌入框架"],
      frameId: 2
    },
    {
      id: "preview-3",
      url: "https://files.example.edu/files/homework-123.pptx",
      filename: "第一二章作业.pptx",
      extension: "pptx",
      sources: ["页面链接"],
      frameId: 0
    }
  ]
};

function createIcon(id, className) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (className) svg.setAttribute("class", className);
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#" + id);
  svg.appendChild(use);
  return svg;
}

function setPageLabel(data) {
  try {
    const url = new URL(data.pageUrl);
    const host = url.hostname.replace(/^www\./i, "");
    elements.pageHost.textContent = host + (data.frameCount > 1 ? " · " + data.frameCount + " 个框架" : "");
  } catch (error) {
    elements.pageHost.textContent = data.pageTitle || "当前页面";
  }
  elements.pageHost.title = data.pageTitle || data.pageUrl || "";
}

function showNotice(message, type) {
  clearTimeout(state.noticeTimer);
  elements.notice.hidden = false;
  elements.notice.classList.toggle("is-error", type === "error");
  elements.noticeIcon.setAttribute("href", type === "error" ? "#icon-alert" : "#icon-check");
  elements.noticeText.textContent = message;
  state.noticeTimer = setTimeout(() => {
    elements.notice.hidden = true;
  }, type === "error" ? 6500 : 3600);
}

function hideNotice() {
  clearTimeout(state.noticeTimer);
  elements.notice.hidden = true;
}

function makeSkeletonBlock(className) {
  const block = document.createElement("span");
  block.className = "skeleton-block " + className;
  return block;
}

function renderSkeleton() {
  elements.results.setAttribute("aria-busy", "true");
  const list = document.createElement("div");
  list.className = "skeleton-list";
  for (let index = 0; index < 3; index += 1) {
    const card = document.createElement("div");
    card.className = "skeleton-card";
    const copy = document.createElement("span");
    copy.className = "skeleton-copy";
    copy.append(makeSkeletonBlock("skeleton-title"), makeSkeletonBlock("skeleton-meta"));
    card.append(
      makeSkeletonBlock("skeleton-badge"),
      copy,
      makeSkeletonBlock("skeleton-button")
    );
    list.appendChild(card);
  }
  elements.results.replaceChildren(list);
}

function createState(stateClass, iconId, titleText, descriptionText) {
  const container = document.createElement("div");
  container.className = stateClass;
  const inner = document.createElement("div");
  inner.className = "state-inner";
  const icon = document.createElement("span");
  icon.className = "state-icon";
  icon.appendChild(createIcon(iconId));
  const title = document.createElement("h2");
  title.textContent = titleText;
  const description = document.createElement("p");
  description.textContent = descriptionText;
  inner.append(icon, title, description);
  if (stateClass === "error-state") {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "retry-button";
    retry.textContent = "重新扫描";
    retry.addEventListener("click", scanCurrentTab);
    inner.appendChild(retry);
  }
  container.appendChild(inner);
  return container;
}

function renderEmpty() {
  elements.results.setAttribute("aria-busy", "false");
  elements.results.replaceChildren(
    createState(
      "empty-state",
      "icon-file-search",
      "未发现可下载文档",
      "打开文档或播放器后，再重新扫描当前页面。"
    )
  );
}

function renderError(message) {
  elements.results.setAttribute("aria-busy", "false");
  elements.results.replaceChildren(
    createState("error-state", "icon-alert", "无法扫描此页面", message)
  );
}

function buildDownloadButton(candidate) {
  const button = document.createElement("button");
  const downloaded = state.downloaded.has(candidate.url);
  const busy = state.busy.has(candidate.url);
  button.type = "button";
  button.className = "download-button";
  button.dataset.url = candidate.url;
  button.disabled = busy || downloaded;
  button.title = downloaded ? "已开始下载" : busy ? "正在下载" : "下载此文档";
  button.setAttribute("aria-label", button.title + "：" + candidate.filename);
  if (downloaded) button.classList.add("is-done");
  if (busy) button.classList.add("is-busy");
  button.append(
    createIcon("icon-download", "download-icon"),
    createIcon("icon-check", "check-icon")
  );
  return button;
}

function renderCandidates() {
  if (!state.candidates.length) {
    renderEmpty();
    return;
  }

  elements.results.setAttribute("aria-busy", "false");
  const list = document.createElement("div");
  list.className = "document-list";
  for (const candidate of state.candidates) {
    const card = document.createElement("article");
    card.className = "document-card";
    const badge = document.createElement("span");
    badge.className = "file-badge " + (candidate.extension === "pdf" ? "is-pdf" : "is-office");
    badge.textContent = String(candidate.extension || "file").toUpperCase();
    const copy = document.createElement("div");
    copy.className = "document-copy";
    const name = document.createElement("h2");
    name.className = "document-name";
    name.textContent = candidate.filename;
    name.title = candidate.filename;
    const meta = document.createElement("p");
    meta.className = "document-meta";
    const source = Array.isArray(candidate.sources) && candidate.sources.length
      ? candidate.sources.join(" / ")
      : "页面内容";
    meta.textContent = "来源 · " + source;
    copy.append(name, meta);
    card.append(badge, copy, buildDownloadButton(candidate));
    list.appendChild(card);
  }
  elements.results.replaceChildren(list);
}

function updateSummary() {
  const total = state.candidates.length;
  const downloaded = state.candidates.filter((candidate) => state.downloaded.has(candidate.url)).length;
  const remaining = total - downloaded;
  if (state.scanning) {
    elements.documentCount.textContent = "正在扫描";
    elements.downloadAllLabel.textContent = "扫描中";
    elements.downloadAllButton.disabled = true;
    return;
  }
  elements.documentCount.textContent = total === 1 ? "1 个文档" : total + " 个文档";
  if (state.bulkDownloading) {
    elements.downloadAllLabel.textContent = "下载中";
    elements.downloadAllButton.disabled = true;
    return;
  }
  elements.downloadAllLabel.textContent = remaining === 0 && total > 0 ? "已全部下载" : "下载全部";
  elements.downloadAllButton.disabled = total === 0 || remaining === 0;
}

function findButton(url) {
  return Array.from(elements.results.querySelectorAll(".download-button"))
    .find((button) => button.dataset.url === url);
}

function setButtonBusy(button, busy) {
  if (!button) return;
  button.classList.toggle("is-busy", busy);
  button.classList.remove("is-error");
  button.disabled = busy || button.classList.contains("is-done");
  button.title = busy ? "正在下载" : button.classList.contains("is-done") ? "已开始下载" : "下载此文档";
  button.setAttribute("aria-label", button.title);
}

async function sendDownload(candidate) {
  if (state.preview) {
    await new Promise((resolve) => setTimeout(resolve, 320));
    return { ok: true, id: "preview" };
  }
  return chrome.runtime.sendMessage({
    type: "DOWNLOAD_DOCUMENT",
    tabId: state.tabId,
    candidate
  });
}

async function executeDownload(candidate, quiet) {
  if (state.busy.has(candidate.url) || state.downloaded.has(candidate.url)) return false;
  const button = findButton(candidate.url);
  state.busy.add(candidate.url);
  setButtonBusy(button, true);
  let result;
  try {
    result = await sendDownload(candidate);
  } catch (error) {
    result = { ok: false, message: "扩展后台暂时不可用，请重新打开弹窗。" };
  }
  state.busy.delete(candidate.url);

  if (result && result.ok) {
    state.downloaded.add(candidate.url);
    if (button) {
      button.classList.add("is-done");
      button.classList.remove("is-busy", "is-error");
      button.disabled = true;
      button.title = "已开始下载";
      button.setAttribute("aria-label", "已开始下载：" + candidate.filename);
    }
    if (!quiet) showNotice("已开始下载：" + candidate.filename, "success");
    return true;
  }

  const message = result && result.message ? result.message : "下载失败";
  if (button) {
    button.classList.remove("is-busy");
    button.classList.add("is-error");
    button.disabled = false;
    button.title = message;
    button.setAttribute("aria-label", "重试下载：" + candidate.filename);
  }
  if (!quiet) showNotice(message, "error");
  return false;
}

async function downloadAll() {
  if (state.bulkDownloading || state.scanning) return;
  const pending = state.candidates.filter((candidate) => !state.downloaded.has(candidate.url));
  if (!pending.length) return;
  hideNotice();
  state.bulkDownloading = true;
  updateSummary();
  let completed = 0;
  let failed = 0;
  for (const candidate of pending) {
    const ok = await executeDownload(candidate, true);
    if (ok) completed += 1;
    else failed += 1;
  }
  state.bulkDownloading = false;
  updateSummary();
  if (failed) {
    showNotice("已开始下载 " + completed + " 个，另有 " + failed + " 个失败。", "error");
  } else {
    showNotice("已开始下载全部 " + completed + " 个文档。", "success");
  }
}

async function scanCurrentTab() {
  if (state.scanning) return;
  state.scanning = true;
  state.busy.clear();
  hideNotice();
  elements.rescanButton.classList.add("is-spinning");
  elements.rescanButton.disabled = true;
  elements.pageHost.textContent = "正在读取当前页面";
  renderSkeleton();
  updateSummary();

  try {
    let response;
    if (state.preview) {
      await new Promise((resolve) => setTimeout(resolve, 140));
      response = previewResponse;
    } else {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tabs[0] || typeof tabs[0].id !== "number") throw new Error("未找到当前标签页。");
      state.tabId = tabs[0].id;
      response = await chrome.runtime.sendMessage({ type: "SCAN_TAB", tabId: state.tabId });
    }
    if (!response || response.error) throw new Error(response && response.error || "页面扫描失败。");
    state.candidates = Array.isArray(response.candidates) ? response.candidates : [];
    setPageLabel(response);
    state.scanning = false;
    updateSummary();
    renderCandidates();
  } catch (error) {
    state.candidates = [];
    state.scanning = false;
    elements.pageHost.textContent = "当前页面不可用";
    updateSummary();
    renderError(String(error && error.message || error || "页面扫描失败。"));
  } finally {
    state.scanning = false;
    elements.rescanButton.classList.remove("is-spinning");
    elements.rescanButton.disabled = false;
    updateSummary();
  }
}

elements.rescanButton.addEventListener("click", scanCurrentTab);
elements.downloadAllButton.addEventListener("click", downloadAll);
elements.results.addEventListener("click", (event) => {
  const button = event.target.closest(".download-button");
  if (!button || button.disabled) return;
  const candidate = state.candidates.find((item) => item.url === button.dataset.url);
  if (candidate) executeDownload(candidate, false).then(updateSummary);
});

scanCurrentTab();
