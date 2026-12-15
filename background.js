importScripts("scanner.js");

const RESTRICTED_URL_PREFIXES = [
  "chrome://",
  "edge://",
  "about:",
  "chrome-extension://",
  "extension://",
  "devtools://",
  "view-source:"
];

function isRestrictedPage(url) {
  return !url || RESTRICTED_URL_PREFIXES.some((prefix) => url.startsWith(prefix));
}

function extensionFromHref(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "data:") {
      if (/^data:application\/pdf/i.test(value)) return "pdf";
      return "";
    }
    const match = decodeURIComponent(url.pathname).match(/\.(pdf|pptx|ppt)$/i);
    return match ? match[1].toLowerCase() : "";
  } catch (error) {
    return "";
  }
}

function candidateFromTabUrl(value) {
  const extension = extensionFromHref(value);
  if (!extension) return null;
  let filename = "下载文档." + extension;
  try {
    const url = new URL(value);
    if (url.protocol === "data:") {
      filename = "下载文档." + extension;
    } else {
      const pathName = decodeURIComponent(url.pathname.split("/").pop() || "");
      if (pathName) filename = pathName;
    }
  } catch (error) {
    return null;
  }
  return {
    url: value,
    filename,
    extension,
    source: "标签页地址",
    score: 70
  };
}

function sanitizeFilename(filename, fallbackExtension) {
  const extension =
    (String(filename || "").match(/\.(pdf|pptx|ppt)$/i) || [])[1] ||
    fallbackExtension ||
    "pdf";
  let name = String(filename || "下载文档")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 180);
  if (!name) name = "下载文档";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name += "_";
  if (!new RegExp("\\." + extension + "$", "i").test(name)) {
    name += "." + extension.toLowerCase();
  }
  return name;
}

function canonicalizeCandidate(candidate) {
  if (!candidate || typeof candidate.url !== "string") return "";
  if (
    !/^(https?:|blob:|data:application\/pdf)/i.test(candidate.url) ||
    candidate.url.length > 16000
  ) {
    return "";
  }
  if (candidate.url.startsWith("blob:") || candidate.url.startsWith("data:")) {
    return candidate.url;
  }
  try {
    const url = new URL(candidate.url);
    url.hash = "";
    return url.href;
  } catch (error) {
    return "";
  }
}

function mergeCandidates(frameResults) {
  const merged = new Map();
  for (const frame of frameResults) {
    if (!frame.result || !Array.isArray(frame.result.candidates)) continue;
    for (const candidate of frame.result.candidates) {
      const canonical = canonicalizeCandidate(candidate);
      if (!canonical) continue;
      const extension =
        candidate.extension || extensionFromHref(canonical) || "pdf";
      if (!["pdf", "ppt", "pptx"].includes(extension)) continue;
      const filename = sanitizeFilename(candidate.filename, extension);
      const existing = merged.get(canonical);
      const score = Number(candidate.score) || 0;
      if (existing) {
        existing.score = Math.max(existing.score, score);
        if (
          score > existing.bestScore &&
          filename !== "下载文档." + extension
        ) {
          existing.filename = filename;
          existing.bestScore = score;
        }
        if (candidate.source && !existing.sources.includes(candidate.source)) {
          existing.sources.push(candidate.source);
        }
        continue;
      }
      merged.set(canonical, {
        id: "",
        url: canonical,
        filename,
        extension,
        frameId: typeof frame.frameId === "number" ? frame.frameId : 0,
        frameUrl: frame.result.pageUrl || "",
        sources: candidate.source ? [candidate.source] : [],
        score,
        bestScore: score
      });
    }
  }

  const candidates = Array.from(merged.values())
    .sort((left, right) => right.score - left.score || left.filename.localeCompare(right.filename))
    .map((candidate, index) => {
      candidate.sources = candidate.sources.slice(0, 2);
      candidate.id = "doc-" + index + "-" + candidate.url.length;
      delete candidate.score;
      delete candidate.bestScore;
      return candidate;
    });

  return candidates;
}

async function scanTab(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (error) {
    throw new Error("无法读取当前标签页。");
  }
  if (isRestrictedPage(tab.url)) {
    throw new Error("浏览器内部页面不支持扫描，请打开普通网页或文档播放器。");
  }

  const directCandidate = candidateFromTabUrl(tab.url);
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: DocScanner.scanFrame
    });
  } catch (error) {
    if (directCandidate) {
      return {
        pageTitle: tab.title || directCandidate.filename,
        pageUrl: tab.url || "",
        frameCount: 1,
        candidates: mergeCandidates([
          {
            frameId: 0,
            result: {
              pageUrl: tab.url,
              candidates: [directCandidate]
            }
          }
        ])
      };
    }
    const message = String(error && error.message || error);
    if (/cannot access|cannot be scripted|missing host permission/i.test(message)) {
      throw new Error("无法访问此页面或其部分框架，请刷新页面后重试。");
    }
    throw new Error("页面扫描失败：" + message);
  }

  const scanResults = directCandidate
    ? [
        {
          frameId: 0,
          result: {
            pageUrl: tab.url,
            candidates: [directCandidate]
          }
        },
        ...results
      ]
    : results;
  const candidates = mergeCandidates(scanResults);
  return {
    pageTitle: results.find((entry) => entry.result && entry.result.pageTitle)?.result.pageTitle || tab.title || "",
    pageUrl: tab.url || "",
    frameCount: results.length,
    candidates
  };
}

async function downloadBlobCandidate(tabId, candidate) {
  if (!candidate || !String(candidate.url || "").startsWith("blob:")) {
    return { ok: false, message: "无效的 Blob 文档地址。" };
  }
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [Number(candidate.frameId) || 0] },
      func: DocScanner.downloadBlobInFrame,
      args: [candidate.url, sanitizeFilename(candidate.filename, candidate.extension)]
    });
  } catch (error) {
    return { ok: false, message: "Blob 文档所在框架已变化，请重新扫描。" };
  }
  const result = results && results[0] && results[0].result;
  return result && result.ok
    ? { ok: true, mode: "blob", id: null }
    : { ok: false, message: result && result.message || "Blob 下载失败。" };
}

async function downloadCandidate(tabId, candidate) {
  const canonical = canonicalizeCandidate(candidate);
  if (!canonical) return { ok: false, message: "不支持或无效的下载地址。" };
  if (canonical.startsWith("blob:")) {
    return downloadBlobCandidate(tabId, { ...candidate, url: canonical });
  }

  const filename = sanitizeFilename(candidate.filename, candidate.extension);
  try {
    const id = await chrome.downloads.download({
      url: canonical,
      filename: "网页文档/" + filename,
      conflictAction: "uniquify",
      saveAs: false
    });
    return { ok: true, id, filename };
  } catch (error) {
    return {
      ok: false,
      message: String(error && error.message || "浏览器拒绝了下载请求。")
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (message.type === "SCAN_TAB") {
    scanTab(Number(message.tabId))
      .then(sendResponse)
      .catch((error) => sendResponse({ error: String(error && error.message || error) }));
    return true;
  }

  if (message.type === "DOWNLOAD_DOCUMENT") {
    downloadCandidate(Number(message.tabId), message.candidate)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, message: String(error && error.message || error) }));
    return true;
  }

  return false;
});
