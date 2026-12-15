# 网页文档下载器

一个可直接加载到 Microsoft Edge / Google Chrome 的 Manifest V3 扩展，用于发现网页和播放器里嵌入的 PDF、PPT、PPTX 文档，并下载该会话本来就可以访问的原始文件。

## 安装

1. 在 Edge 地址栏打开 `edge://extensions`，或在 Chrome 打开 `chrome://extensions`。
2. 开启“开发人员模式”。
3. 选择“加载解压缩的扩展”，然后选择本目录：
   `F:\Codex\play\browser-doc-downloader`
4. 回到已经打开的文档页面并刷新一次，再点击工具栏中的“网页文档下载器”。
5. 扫描完成后，点击单个文档右侧按钮，或点击“下载全部”。

文件默认保存到浏览器的 `下载/网页文档` 目录。若目录不可写，浏览器会自动改用可用的下载目录。

## 可识别的内容

- 直接指向 `.pdf`、`.ppt`、`.pptx` 的链接和资源。
- `iframe`、`embed`、`object` 中嵌入的文档。
- PDF.js 一类地址，如 `viewer.html?file=https%3A%2F%2F...%2Ffile.pdf`。
- 播放器内联配置中的 `download`、`downloadUrl`、`fileUrl`、`pdfUrl`、`suffix` 等字段。
- 常见元素数据属性中的下载地址和文件名。
- `blob:` 嵌入文档和 PDF `data:` 地址。
- Chaoxing 页面中播放器已经生成的下载地址，例如 `d0.cldisk.com/download/...`。

扩展只使用当前页面已经获得的地址，不会破解加密文件、绕过登录、改写签名或恢复被拆成图片/视频流的文档。受 DRM 保护、只有画布渲染、必须重新授权或链接已过期的内容，可能无法下载。

## 权限说明

- `activeTab`：只在你点击扩展时读取当前标签页。
- `scripting`：扫描当前标签页及其文档框架。
- `downloads`：把识别出的文件交给浏览器下载管理器。
- `http://*/*`、`https://*/*`：允许上面的扫描进入跨域播放器框架。扩展不把这些数据发送到外部服务器，也不保存扫描结果。

## 开发与测试

运行纯逻辑测试：

```powershell
node --test tests/*.test.js
```

运行真实 Edge 集成测试：

```powershell
node tests/browser-integration.js
```

集成测试会在隐藏窗口位置启动一个独立的临时 Edge 配置，加载未打包扩展，并验证四层框架、Chaoxing 风格配置、PDF.js 参数、extensionless 接口、blob 文档和最终下载文件名。测试结束后会清理临时配置与下载文件。

重新生成扩展图标：

```powershell
node tools/generate-icons.js
```
