#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""One-shot patcher for /workspace/_worker.js (CRLF file).

Adds the CDN_BASE config point + cdnBase() helper, and replaces the two old
duplicate inline `getCfipPage()` functions with the single CDN-backed
`getCfipPageHtml(env)` front-end shell (資源全部走 jsDelivr).
"""
import io

PATH = '/workspace/_worker.js'
src = io.open(PATH, 'r', encoding='utf-8', newline='').read()


def crlf(s):
    return s.replace('\r\n', '\n').replace('\n', '\r\n')


# ---------------------------------------------------------------- 1. CDN_BASE + cdnBase()
anchor = "]);  // 在此感谢各位大佬维护的优选域名\r\n"
assert src.count(anchor) == 1, 'anchor count = %d' % src.count(anchor)
addition = crlf(r'''
// 单一配置点：替换下面的 OWNER/REPO 为你的 GitHub 仓库 owner/repo；也可用环境变量 CDN_BASE 覆盖（如固定到某个 tag）
const CDN_BASE = 'https://cdn.jsdelivr.net/gh/OWNER/REPO@latest';

/** 计算实际 CDN 基址：优先环境变量 CDN_BASE，其次内置默认，去掉末尾斜杠 */
function cdnBase(env) {
    return ((env && env.CDN_BASE) || CDN_BASE).replace(/\/+$/, '');
}
''')
src = src.replace(anchor, anchor + addition, 1)

# ---------------------------------------------------------------- 2. helpers to locate the old page fns
comment = "/** GET /cfip?password=xxx 极简无样式上传页（零 CSS / 零外部资源 / 零框架） */"
head = "function getCfipPage() {"
endmark = "</body>\r\n</html>`;\r\n}"

new_fn = crlf(r'''/** GET /cfip?password=xxx 返回「自选优选 IP」前端骨架（全部样式/脚本经 jsDelivr CDN 加载） */
function getCfipPageHtml(env) {
    const cdn = cdnBase(env);
    const cfg = JSON.stringify({ api: '/api/cfip', sub: '/' + subPath, max: 25 });
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>优选 IP 管理</title>
<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>
<link rel="stylesheet" href="${cdn}/dist/cfip.css">
<script defer src="${cdn}/dist/vendor/papaparse.min.js"></script>
<script defer src="${cdn}/dist/cfip.js"></script>
</head>
<body>
<header class="topbar">
  <span class="brand">优选 IP</span>
  <nav><a href="#upload">上传</a><a href="#current">当前列表</a><a href="#notes">说明</a></nav>
  <a class="exit" href="/">退出</a>
</header>
<main>
  <section id="intro">
    <h1>自选优选 IP</h1>
    <p class="lead">在浏览器里解析 CloudflareSpeedTest 导出的 CSV，确认后只把 JSON 写入你自己的 KV。订阅会立即改用这份列表；清空后自动回到内置默认 IP。</p>
    <p class="meta">上限 25 条 · IPv4 / IPv6 · 属地取自 CSV 的「地区码 / 地区」列</p>
  </section>

  <section id="upload" class="card">
    <h2>上传 CSV</h2>
    <div id="drop" tabindex="0" role="button" aria-label="拖入或选择 CSV 文件">
      <p>拖入 CSV 文件，或</p>
      <label class="btn secondary" for="file">选择文件</label>
      <input type="file" id="file" accept=".csv,text/csv,text/plain" hidden>
      <p class="hint" id="fileName">未选择文件</p>
    </div>
    <details id="pasteBox">
      <summary>粘贴文本</summary>
      <textarea id="paste" rows="6" placeholder="排名,IP地址,地区码,地区,延迟(ms),下载速度(MB/s),端口,测速类型"></textarea>
    </details>
    <div id="preview" hidden>
      <p id="previewSummary" class="summary"></p>
      <div class="tablewrap"><table id="previewTable"></table></div>
      <ul id="errors" class="errors" hidden></ul>
      <div class="actions">
        <button id="btnSave" class="btn primary" disabled>保存到 KV</button>
        <button id="btnReset" class="btn secondary">重新选择</button>
      </div>
    </div>
    <p class="hint">表头需包含：排名、IP地址、地区码、地区、延迟(ms)、下载速度(MB/s)、端口、测速类型。字段不含逗号。</p>
  </section>

  <section id="current" class="card">
    <div class="rowhead">
      <h2>当前列表</h2>
      <span id="modeTag" class="tag" hidden>生效中</span>
    </div>
    <p id="currentMeta" class="meta">加载中…</p>
    <input type="search" id="filter" placeholder="筛选 IP 或属地" aria-label="筛选当前列表">
    <div class="tablewrap"><table id="currentTable"></table></div>
    <p id="empty" class="empty" hidden>尚未保存自定义 IP，订阅正在使用内置默认列表。</p>
    <div class="actions">
      <button id="btnRefresh" class="btn secondary">刷新</button>
      <button id="btnClear" class="btn secondary">清空</button>
      <button id="btnCopySub" class="btn secondary">复制订阅地址</button>
      <a id="subLink" class="btn secondary" target="_blank" rel="noreferrer">打开订阅</a>
      <a id="subDefault" class="quiet" target="_blank" rel="noreferrer">仅默认订阅</a>
    </div>
    <p id="undoWrap" class="undo" hidden>已清空。<button id="btnUndo" class="linklike">撤销</button></p>
  </section>

  <section id="notes">
    <h2>说明</h2>
    <ul class="notes">
      <li>解析在本地完成，原始 CSV 文件不会上传；只有整理后的 JSON 会发送到 /api/cfip。</li>
      <li>数据保存在你自己的 KV（键 cfip:custom:v1），不区分用户，仅凭当前密码访问。</li>
      <li>静态资源由 GitHub Action 构建后发布到 jsDelivr；更新后最长约 12 小时全球生效，Action 已主动刷新缓存。</li>
    </ul>
  </section>
</main>
<footer><p>本地解析 · 单文件不超过 512 KB · 保存后立即用于订阅</p></footer>
<div id="status" role="status" aria-live="polite"></div>
<noscript><p class="noscript">此页面需要启用 JavaScript。</p></noscript>
<script>window.CFIP_CONFIG=${cfg};</script>
</body>
</html>`;
}''')

# replace the FIRST old function with the new one
i0 = src.index(comment)
j0 = src.index(head, i0)
e0 = src.index(endmark, j0) + len(endmark)
first_block = src[i0:e0]
assert first_block.startswith(comment) and first_block.endswith('}'), 'first block boundaries wrong'
src = src.replace(first_block, new_fn, 1)

# remove the SECOND (now duplicate) old function entirely
i1 = src.index(comment)
j1 = src.index(head, i1)
e1 = src.index(endmark, j1) + len(endmark)
assert src[e1:] in ('\r\n', ''), 'unexpected trailing bytes: %r' % src[e1:]
src = src[:i1].rstrip('\r\n') + '\r\n'

io.open(PATH, 'w', encoding='utf-8', newline='').write(src)
print('patched OK; bytes=%d' % len(src))
