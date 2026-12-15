(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.DocScanner = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function scanFrame() {
    const supportedExtensions = new Set(["pdf", "ppt", "pptx"]);
    const mimeExtensions = {
      "application/pdf": "pdf",
      "application/x-pdf": "pdf",
      "application/vnd.ms-powerpoint": "ppt",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx"
    };
    const candidates = [];
    const seen = new Map();
    const nameHints = [];
    const pageUrl = String(globalThis.location && globalThis.location.href || "");
    const pageTitle = String(document.title || "").trim();

    function cleanText(value, limit) {
      return String(value || "")
        .replace(/\s+/g, " ")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, limit || 180);
    }

    function safeDecode(value) {
      let output = String(value || "");
      try {
        output = decodeURIComponent(output);
      } catch (error) {
        // Keep the original text when a server uses malformed percent encoding.
      }
      return output;
    }

    function decodeEmbeddedText(value) {
      return String(value || "")
        .replace(/\\u([0-9a-f]{4})/gi, function (_, code) {
          return String.fromCharCode(parseInt(code, 16));
        })
        .replace(/\\x([0-9a-f]{2})/gi, function (_, code) {
          return String.fromCharCode(parseInt(code, 16));
        })
        .replace(/\\\//g, "/")
        .replace(/\\"/g, '"')
        .replace(/\\'/g, "'")
        .replace(/&amp;/gi, "&")
        .replace(/&#38;/g, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'");
    }

    function extensionFromText(value) {
      const text = safeDecode(decodeEmbeddedText(value));
      const match = text.match(/\.(pdf|pptx|ppt)(?=$|[\s?#&'"<>])/i);
      return match ? match[1].toLowerCase() : "";
    }

    function extensionFromMime(value) {
      const mime = String(value || "").toLowerCase().split(";")[0].trim();
      return mimeExtensions[mime] || "";
    }

    function extensionFromUrl(value) {
      if (!value) return "";
      try {
        const parsed = new URL(value, pageUrl);
        if (parsed.protocol === "data:") {
          return extensionFromMime(parsed.pathname);
        }
        const pathExtension = extensionFromText(safeDecode(parsed.pathname));
        if (pathExtension) return pathExtension;

        const likelyParams = new Set([
          "file",
          "filename",
          "fn",
          "name",
          "title",
          "path",
          "fileurl",
          "downloadurl",
          "suffix",
          "ext",
          "format"
        ]);
        for (const [key, parameterValue] of parsed.searchParams) {
          if (!likelyParams.has(key.toLowerCase())) continue;
          const extension = extensionFromText(parameterValue);
          if (extension) return extension;
        }
      } catch (error) {
        return "";
      }
      return "";
    }

    function extensionFromDirectUrl(value) {
      if (!value) return "";
      try {
        const parsed = new URL(value, pageUrl);
        if (parsed.protocol === "data:") {
          return extensionFromMime(parsed.pathname);
        }
        const pathExtension = extensionFromText(safeDecode(parsed.pathname));
        if (pathExtension) return pathExtension;
        const directParams = new Set([
          "filename",
          "fn",
          "name",
          "title",
          "fileurl",
          "downloadurl",
          "suffix",
          "ext",
          "format"
        ]);
        for (const [key, parameterValue] of parsed.searchParams) {
          const normalizedKey = key.toLowerCase();
          if (directParams.has(normalizedKey)) {
            const extension = extensionFromText(parameterValue);
            if (extension) return extension;
          }
          if (
            ["file", "url", "src", "path"].includes(normalizedKey) &&
            !/^(?:https?:|blob:|\/|\.\.?\/)/i.test(safeDecode(parameterValue))
          ) {
            const extension = extensionFromText(parameterValue);
            if (extension) return extension;
          }
        }
      } catch (error) {
        return "";
      }
      return "";
    }

    function addNameHint(value) {
      const name = cleanText(safeDecode(decodeEmbeddedText(value)));
      if (!name || !extensionFromText(name)) return;
      if (!nameHints.includes(name)) nameHints.push(name);
    }

    function filenameFromUrl(value) {
      if (!value || value.startsWith("blob:") || value.startsWith("data:")) return "";
      try {
        const parsed = new URL(value);
        const pathName = safeDecode(parsed.pathname.split("/").pop() || "");
        if (extensionFromText(pathName)) return pathName;
        for (const key of ["fn", "filename", "name", "title", "file"]) {
          const parameterValue = parsed.searchParams.get(key);
          if (parameterValue && extensionFromText(parameterValue)) {
            return safeDecode(parameterValue).split("/").pop();
          }
        }
      } catch (error) {
        return "";
      }
      return "";
    }

    function cleanFilename(value, extension) {
      let name = cleanText(safeDecode(decodeEmbeddedText(value)), 180)
        .replace(/^["']|["']$/g, "")
        .replace(/[<>:"/\\|?*]/g, "-")
        .replace(/[. ]+$/g, "");
      if (!name) name = "下载文档";
      if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name += "_";
      const nameExtension = extensionFromText(name);
      if (nameExtension) return name;
      return name + "." + extension;
    }

    function resolveValue(rawValue) {
      const value = decodeEmbeddedText(rawValue).trim();
      if (!value || value.length > 16000) return null;
      try {
        const resolved = new URL(value, pageUrl);
        if (!["http:", "https:", "blob:", "data:"].includes(resolved.protocol)) return null;
        if (resolved.protocol === "data:" && !/^data:application\/(pdf|octet-stream)/i.test(value)) {
          return null;
        }
        if (resolved.protocol === "blob:" && !value.startsWith("blob:")) return null;
        resolved.hash = "";
        return resolved.href;
      } catch (error) {
        return null;
      }
    }

    function remember(rawValue, source, options) {
      const opts = options || {};
      const resolved = resolveValue(rawValue);
      if (!resolved) return;

      let extension =
        opts.hintExtension ||
        extensionFromText(opts.filename) ||
        extensionFromUrl(resolved);
      const hasDirectExtension = Boolean(extensionFromDirectUrl(resolved));
      const downloadableBlob =
        resolved.startsWith("blob:") && Boolean(extension || opts.filename);
      const downloadableData =
        resolved.startsWith("data:application/pdf") && extension === "pdf";
      const score = Math.min(99, Number(opts.score) || 50);

      if (!extension && opts.filename) extension = extensionFromText(opts.filename);
      if (!extension) return;

      function unpackNestedUrl() {
        if (!resolved.startsWith("http:") && !resolved.startsWith("https:")) return;
        try {
          const parsed = new URL(resolved);
          const nestedKeys = new Set([
            "file",
            "url",
            "src",
            "path",
            "fileurl",
            "downloadurl",
            "document",
            "doc"
          ]);
          for (const [key, nestedValue] of parsed.searchParams) {
            if (!nestedKeys.has(key.toLowerCase())) continue;
            const nestedExtension = extensionFromUrl(nestedValue);
            if (!nestedExtension) continue;
            remember(nestedValue, "播放器参数", {
              filename:
                opts.filename ||
                nameHints[0] ||
                safeDecode(nestedValue).split("/").pop(),
              hintExtension: nestedExtension,
              allowWithoutExtension: false,
              score: Math.min(score, 68)
            });
          }
        } catch (error) {
          // The URL was already validated, so malformed query parameters are safe to ignore.
        }
      }

      if (
        !supportedExtensions.has(extension) ||
        (!hasDirectExtension && !downloadableBlob && !downloadableData && !opts.allowWithoutExtension)
      ) {
        unpackNestedUrl();
        return;
      }

      const explicitName =
        opts.filename || nameHints[0] || filenameFromUrl(resolved) || pageTitle || "下载文档";
      const filename = cleanFilename(explicitName, extension);
      const canonical = resolved.startsWith("blob:") || resolved.startsWith("data:")
        ? resolved
        : resolved.replace(/#.*$/, "");
      const existing = seen.get(canonical);
      const item = {
        url: resolved,
        filename,
        extension,
        source: cleanText(source, 80) || "页面内容",
        score
      };

      if (existing) {
        existing.score = Math.max(existing.score, score);
        if (item.filename !== existing.filename && item.filename !== "下载文档." + extension) {
          existing.filename = item.filename;
        }
        if (item.source && !existing.source.includes(item.source)) {
          existing.source += " / " + item.source;
        }
        return;
      }

      seen.set(canonical, item);
      candidates.push(item);
      unpackNestedUrl();
    }

    function findConfiguredExtension(text) {
      const match = text.match(
        /\b(?:suffix|extension|fileExt|fileType|ext)\b["']?\s*[:=]\s*["']?(pdf|pptx|ppt)\b/i
      );
      return match ? match[1].toLowerCase() : "";
    }

    function collectDomNames() {
      const inputs = document.querySelectorAll("input");
      for (const input of inputs) {
        const marker = String(input.id || "") + " " + String(input.name || "");
        if (!/(file|doc|name|title)/i.test(marker)) continue;
        addNameHint(input.value || input.getAttribute("value"));
      }
    }

    function collectScriptNames(scriptText) {
      const pattern =
        /\b(fileName|filename|fileInfoName|originalName|docName|title|name)\b["']?\s*[:=]\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/gi;
      let match;
      while ((match = pattern.exec(scriptText))) {
        const value = match[2] !== undefined ? match[2] : match[3];
        if (value && extensionFromText(value)) addNameHint(value);
      }
    }

    function scanElements() {
      const descriptors = [
        ["iframe", "src", "嵌入框架"],
        ["embed", "src", "嵌入文档"],
        ["object", "data", "嵌入文档"],
        ["a", "href", "页面链接"],
        ["link", "href", "页面资源"]
      ];
      for (const [tag, attribute, source] of descriptors) {
        let elements = [];
        try {
          elements = document.querySelectorAll(tag + "[" + attribute + "]");
        } catch (error) {
          continue;
        }
        for (const element of elements) {
          const value =
            element.getAttribute(attribute) ||
            element.getAttribute("data-" + attribute) ||
            element.getAttribute("data-url") ||
            element.getAttribute("data-file-url");
          if (!value) continue;
          const mime = element.getAttribute("type") || element.getAttribute("data-type");
          const hintExtension = extensionFromMime(mime);
          const filename =
            element.getAttribute("download") ||
            element.getAttribute("data-filename") ||
            element.getAttribute("data-file-name") ||
            element.getAttribute("data-title") ||
            (tag === "a" ? cleanText(element.textContent, 160) : "");
          const linkIsDownload = tag === "a" && element.hasAttribute("download");
          const mediaElement = tag === "embed" || tag === "object" || tag === "iframe";
          remember(value, source, {
            filename,
            hintExtension,
            allowWithoutExtension:
              Boolean(hintExtension) || linkIsDownload,
            score: tag === "a" || tag === "link" ? 82 : 74
          });
        }
      }

      const dataElements = document.querySelectorAll(
        "[data-url], [data-file-url], [data-download-url], [data-src]"
      );
      for (const element of dataElements) {
        const value =
          element.getAttribute("data-file-url") ||
          element.getAttribute("data-download-url") ||
          element.getAttribute("data-url") ||
          element.getAttribute("data-src");
        const filename =
          element.getAttribute("data-filename") ||
          element.getAttribute("data-file-name") ||
          element.getAttribute("data-title") ||
          "";
        remember(value, "播放器数据", {
          filename,
          hintExtension: extensionFromText(filename),
          allowWithoutExtension: Boolean(extensionFromText(filename)),
          score: 86
        });
      }
    }

    function scanScripts() {
      let scriptText = "";
      for (const script of Array.from(document.scripts || [])) {
        if (script.textContent) scriptText += script.textContent + "\n;\n";
      }
      collectScriptNames(scriptText);

      const pattern =
        /\b(download(?:Url|URL)?|file(?:Url|URL)?|pdf(?:Url|URL)?|document(?:Url|URL)?|src|url|file|path)\b\s*["']?\s*[:=]\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/gi;
      let match;
      while ((match = pattern.exec(scriptText))) {
        const key = match[1].toLowerCase();
        const value = match[2] !== undefined ? match[2] : match[3];
        if (!value || value.length > 14000) continue;
        const context = scriptText.slice(
          Math.max(0, match.index - 600),
          Math.min(scriptText.length, pattern.lastIndex + 1100)
        );
        const configuredExtension = findConfiguredExtension(context);
        const keyAllowsEndpoint =
          /^(download|downloadurl|fileurl|pdfurl|documenturl)$/.test(key) ||
          /\/?(download|file|document|pdf)\b/i.test(value);

        remember(value, "页面配置", {
          filename: nameHints[0],
          hintExtension: configuredExtension,
          allowWithoutExtension: Boolean(configuredExtension) && keyAllowsEndpoint,
          score: /download/.test(key) ? 96 : 88
        });
      }
    }

    function scanResources() {
      if (!globalThis.performance || !performance.getEntriesByType) return;
      let entries = [];
      try {
        entries = performance.getEntriesByType("resource");
      } catch (error) {
        return;
      }
      for (const entry of entries) {
        if (!entry || !entry.name || !extensionFromUrl(entry.name)) continue;
        remember(entry.name, "页面资源", {
          filename: nameHints[0],
          hintExtension: extensionFromUrl(entry.name),
          score: 62
        });
      }
    }

    try {
      collectDomNames();
    } catch (error) {
      // Restricted or unusual documents can reject DOM queries; continue with other signals.
    }
    try {
      scanElements();
    } catch (error) {
      // Keep any candidates collected before an unsupported element was encountered.
    }
    try {
      scanScripts();
    } catch (error) {
      // Remote scripts are not readable from the DOM, which is expected on some viewers.
    }
    try {
      scanResources();
    } catch (error) {
      // Resource timing is optional.
    }

    return {
      pageUrl,
      pageTitle: cleanText(pageTitle, 100),
      candidates
    };
  }

  function downloadBlobInFrame(url, filename) {
    return fetch(url)
      .then(function (response) {
        if (!response.ok) throw new Error("Blob response " + response.status);
        return response.blob();
      })
      .then(function (blob) {
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = filename;
        anchor.style.display = "none";
        document.documentElement.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(function () {
          URL.revokeObjectURL(objectUrl);
        }, 30000);
        return { ok: true };
      })
      .catch(function (error) {
        return { ok: false, message: String(error && error.message || error) };
      });
  }

  return {
    scanFrame,
    downloadBlobInFrame
  };
});
