#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""One-shot patcher for /workspace/_worker.js (CRLF file). Adds the personal
custom "优选IP" (cfip) feature: /cfip page + /api/cfip JSON routes + KV-backed
subscription generation with fallback to DEFAULT_CFIP."""
import io, sys

PATH = '/workspace/_worker.js'
src = io.open(PATH, 'r', encoding='utf-8', newline='').read()


def crlf(s):
    return s.replace('\r\n', '\n').replace('\n', '\r\n')


def rep(old, new, count=1):
    global src
    assert src.count(old) == count, 'expected %d occurrence(s), found %d for: %r' % (count, src.count(old), old[:80])
    src = src.replace(old, new)


# ---------------------------------------------------------------- 1. cfip -> DEFAULT_CFIP
old_decl = "let cfip = [ // 格式:优选域名:端口#备注名称、优选IP:端口#备注名称、[ipv6优选]:端口#备注名称、优选域名#备注 \r\n"
new_decl = "const DEFAULT_CFIP = Object.freeze([ // 格式:优选域名:端口#备注名称、优选IP:端口#备注名称、[ipv6优选]:端口#备注名称、优选域名#备注（默认回退列表，一条不删） \r\n"
rep(old_decl, new_decl)

old_close = "];  // 在此感谢各位大佬维护的优选域名\r\n"
new_close = "]);  // 在此感谢各位大佬维护的优选域名\r\n"
rep(old_close, new_close)

# ---------------------------------------------------------------- 2. subscription: cfip.map -> effectiveCfip.map
rep("                    const vlsLinks = cfip.map(cdnItem => {",
    "                    const vlsLinks = effectiveCfip.map(cdnItem => {")
rep("                        const troLinks = cfip.map(cdnItem => {",
    "                        const troLinks = effectiveCfip.map(cdnItem => {")

# ---------------------------------------------------------------- 3. new routes before the GET/404 fallback
anchor = "            return new Response('Not Found', { status: 404 });\r\n"
routes = crlf("""            // ==================== 自选优选IP：/cfip 页面 与 /api/cfip JSON 接口 ====================
            // （放在订阅判断与非 GET 兜底之前；全部同源访问，不需要 CORS）
            if (pathname.toLowerCase() === '/cfip') {
                if (request.method !== 'GET') {
                    return cfipJsonResp({ ok: false, error: 'method not allowed' }, 405);
                }
                if (!cfipCheckAuth(request, url, env)) {
                    return new Response('unauthorized', {
                        status: 401,
                        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
                    });
                }
                return new Response(getCfipPage(), {
                    status: 200,
                    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
                });
            }
            if (pathname.toLowerCase() === '/api/cfip') {
                return await handleCfipApi(request, env, url);
            }

""")
rep(anchor, routes + anchor)

# ---------------------------------------------------------------- 3b. subscription: compute effective list once
sub_anchor = crlf("""                if (url.pathname.toLowerCase().includes(`/${subPath.toLowerCase()}`)) {
                    const currentDomain = url.hostname;
""")
sub_insert = crlf("""                if (url.pathname.toLowerCase().includes(`/${subPath.toLowerCase()}`)) {
                    // 自定义优先，KV 空/坏/未绑定时自动回退 DEFAULT_CFIP（绝不因此 500）
                    const effectiveCfip = await getEffectiveCfipList(env, url);
                    const currentDomain = url.hostname;
""")
rep(sub_anchor, sub_insert)

# ---------------------------------------------------------------- 4. helper functions appended at EOF
helpers = crlf('''
// ============================================================================
// 个人自用「自选优选 IP」功能（CSV 解析全部在前端完成，后端只收 JSON + 写 KV）
// 路由: GET /cfip?password=xxx | POST|GET|DELETE /api/cfip
// KV 绑定: [[kv_namespaces]] binding = "CFIP_KV"
// ============================================================================
const CFIP_MAX_ITEMS = 25;            // 最多保存 25 条
const CFIP_KV_KEY = 'cfip:custom:v1'; // 单用户：一个 key
const CFIP_MERGE_CAP = 60;            // merge 模式上限
const CFIP_BODY_LIMIT = 256 * 1024;   // 请求体上限 256KB

function cfipJsonResp(data, status) {
    return new Response(JSON.stringify(data), {
        status: status || 200,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        },
    });
}

/** 统一鉴权: ?password=xxx / X-Admin-Password / Authorization: Bearer（密码不写日志） */
function cfipCheckAuth(request, url, env) {
    const ref = env.PASSWORD || env.PASSWD || env.password || password;
    let provided = url.searchParams.get('password') || request.headers.get('X-Admin-Password') || '';
    if (!provided) {
        const authH = request.headers.get('Authorization') || '';
        if (/^Bearer\\s+/i.test(authH)) provided = authH.replace(/^Bearer\\s+/i, '').trim();
    }
    return !!ref && String(provided) === String(ref);
}

/** IP 规范化（URL 技巧，避免手写超长正则）: 返回 { ip, family } 或 null */
function cfipCanonicalIp(raw) {
    if (typeof raw !== 'string') return null;
    let s = raw.trim().replace(/^\\[/, '').replace(/\\]$/, '').split('%')[0].toLowerCase();
    if (!s) return null;
    if (/^(?:[0-9]{1,3}\\.){3}[0-9]{1,3}$/.test(s)) {
        const segs = s.split('.');
        for (const q of segs) { const n = Number(q); if (!(Number.isInteger(n) && n >= 0 && n <= 255)) return null; }
        return { ip: s, family: 'v4' };
    }
    if (s.includes(':')) {
        try {
            const u = new URL(`http://[${s}]`);
            return { ip: u.hostname.slice(1, -1), family: 'v6' }; // URL 解析器给出规范化压缩小写形式
        } catch { return null; }
    }
    return null;
}

/** host 由后端根据 ip 重新计算: v6 加中括号 */
function cfipHostOf(ipObj) {
    return ipObj.family === 'v6' ? '[' + ipObj.ip + ']' : ipObj.ip;
}

function cfipCleanRemark(s) {
    return String(s).replace(/[\\u0000-\\u001F\\u007F#]/g, '').trim();
}

function cfipShortStr(v, max) {
    if (typeof v !== 'string') return '';
    return v.trim().slice(0, max || 64);
}

/** 轻量防御性校验（不信任前端）: items -> { items, warnings, truncated } */
function cfipValidateItems(raw) {
    const out = [], warnings = [];
    if (!Array.isArray(raw)) return { items: out, warnings, truncated: false };
    let idx = 0;
    for (const it of raw) {
        idx++;
        if (!it || typeof it !== 'object') { warnings.push({ index: idx, reason: 'not an object' }); continue; }
        const c = cfipCanonicalIp(it.ip);
        if (!c) { warnings.push({ index: idx, reason: 'invalid ip', value: String(it.ip ?? '').slice(0, 64) }); continue; }
        let port = parseInt(it.port, 10);
        if (!(port >= 1 && port <= 65535)) port = 443;
        const regionCode = cfipShortStr(it.regionCode, 64);
        const region = cfipShortStr(it.region, 64);
        let remark = cfipCleanRemark(typeof it.remark === 'string' ? it.remark : '');
        if (!remark) remark = cfipCleanRemark(`${idx}-${regionCode || 'UN'}`);
        const item = {
            ip: c.ip,
            host: cfipHostOf(c),
            port,
            remark,
            regionCode,
            region,
            type: cfipShortStr(it.type, 64),
        };
        const rank = Number(it.rank);
        if (Number.isFinite(rank)) item.rank = rank;
        const lat = Number(it.latencyMs);
        if (Number.isFinite(lat)) item.latencyMs = lat;
        const dl = Number(it.downloadMbps);
        if (Number.isFinite(dl)) item.downloadMbps = dl;
        out.push(item);
    }
    // 按 ip:port 去重
    const seen = new Set();
    const deduped = [];
    for (const it of out) {
        const k = `${it.ip}:${it.port}`;
        if (seen.has(k)) continue;
        seen.add(k);
        deduped.push(it);
    }
    // 备注重复追加 -2/-3
    const cnt = new Map();
    for (const it of deduped) {
        const base = it.remark || 'ip';
        const n = (cnt.get(base) || 0) + 1;
        cnt.set(base, n);
        it.remark = n > 1 ? `${base}-${n}` : base;
    }
    const truncated = deduped.length > CFIP_MAX_ITEMS;
    if (truncated) { warnings.push({ reason: `truncated to ${CFIP_MAX_ITEMS}` }); }
    return { items: deduped.slice(0, CFIP_MAX_ITEMS), warnings, truncated };
}

async function cfipReadKv(env) {
    if (!env || !env.CFIP_KV) return null;
    try {
        const txtVal = await env.CFIP_KV.get(CFIP_KV_KEY);
        if (!txtVal) return null;
        const obj = JSON.parse(txtVal);
        return (obj && Array.isArray(obj.items)) ? obj : null;
    } catch { return null; }
}

/** KV items -> "host:port#remark" 字符串数组（兼容现有订阅解析器） */
function cfipItemsToLines(items) {
    return (items || []).map(it => `${it.host}:${it.port}#${cfipCleanRemark(it.remark) || 'custom'}`);
}

function cfipDedupeStrings(arr) {
    const seen = new Set(), out = [];
    for (const s of arr) { if (!seen.has(s)) { seen.add(s); out.push(s); } }
    return out;
}

/** 订阅生成用有效列表: auto(默认)=自定义优先回退默认; default; merge */
async function getEffectiveCfipList(env, url) {
    let custom = [];
    try {
        const data = await cfipReadKv(env);
        if (data) custom = cfipItemsToLines(data.items);
    } catch { custom = []; }
    const mode = ((url && url.searchParams && url.searchParams.get('cfip')) || env.CFIP_MODE || 'auto').toLowerCase();
    if (mode === 'default') return [...DEFAULT_CFIP];
    if (mode === 'merge') return cfipDedupeStrings([...custom, ...DEFAULT_CFIP]).slice(0, CFIP_MERGE_CAP);
    return custom.length ? custom : [...DEFAULT_CFIP]; // auto / custom
}

/** /api/cfip 路由（POST/GET/DELETE），放在非 GET 兜底之前 */
async function handleCfipApi(request, env, url) {
    if (!cfipCheckAuth(request, url, env)) {
        return cfipJsonResp({ ok: false, error: 'unauthorized' }, 401);
    }
    if (!env || !env.CFIP_KV) {
        return cfipJsonResp({ ok: false, error: 'KV binding CFIP_KV is not configured' }, 500);
    }
    const method = request.method.toUpperCase();

    if (method === 'DELETE') {
        try { await env.CFIP_KV.delete(CFIP_KV_KEY); } catch {}
        return cfipJsonResp({ ok: true, message: 'custom cfip cleared' });
    }

    if (method === 'GET') {
        const data = await cfipReadKv(env);
        return cfipJsonResp({
            ok: true,
            customCount: data ? data.items.length : 0,
            defaultCount: DEFAULT_CFIP.length,
            updatedAt: data ? (data.updatedAt || '') : '',
            items: data ? data.items : [],
        });
    }

    if (method === 'POST') {
        const ct = (request.headers.get('Content-Type') || '').toLowerCase();
        if (!ct.includes('application/json')) {
            return cfipJsonResp({ ok: false, error: 'Content-Type must be application/json' }, 415);
        }
        const lenHdr = parseInt(request.headers.get('Content-Length') || '0', 10);
        if (lenHdr > CFIP_BODY_LIMIT) {
            return cfipJsonResp({ ok: false, error: 'request body too large (max 256KB)' }, 413);
        }
        let bodyText;
        try { bodyText = await request.text(); } catch { bodyText = ''; }
        if (bodyText.length > CFIP_BODY_LIMIT) {
            return cfipJsonResp({ ok: false, error: 'request body too large (max 256KB)' }, 413);
        }
        let parsed;
        try { parsed = JSON.parse(bodyText); } catch {
            return cfipJsonResp({ ok: false, error: 'invalid JSON' }, 400);
        }
        const rawItems = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.items) ? parsed.items : null);
        if (!rawItems) {
            return cfipJsonResp({ ok: false, error: 'missing items array' }, 400);
        }
        const { items, warnings, truncated } = cfipValidateItems(rawItems);
        if (items.length === 0) {
            return cfipJsonResp({ ok: false, error: 'no valid ip' }, 400);
        }
        const updatedAt = new Date().toISOString();
        try {
            await env.CFIP_KV.put(CFIP_KV_KEY, JSON.stringify({ version: 1, updatedAt, count: items.length, items }));
        } catch {
            return cfipJsonResp({ ok: false, error: 'KV write failed' }, 500);
        }
        return cfipJsonResp({ ok: true, count: items.length, max: CFIP_MAX_ITEMS, truncated, updatedAt, warnings, items });
    }

    return cfipJsonResp({ ok: false, error: 'method not allowed' }, 405);
}

/** GET /cfip?password=xxx 极简无样式上传页（零 CSS / 零外部资源 / 零框架） */
function getCfipPage() {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>自选优选IP</title>
</head>
<body>
<h3>自选优选IP（个人自用，最多25条，CSV 解析全部在浏览器完成）</h3>
<p>选择 CSV 文件：<input type="file" id="file" accept=".csv,text/csv"></p>
<p>或直接粘贴 CSV 文本：</p>
<textarea id="paste" rows="10" cols="80"></textarea>
<p>
<button id="btnUpload" type="button">上传保存</button>
<button id="btnView" type="button">查看当前</button>
<button id="btnClear" type="button">清空自定义</button>
</p>
<pre id="out">等待操作…</pre>
<script>
(() => {
'use strict';
// 说明：本数据源字段不含逗号，直接 split(',') 即可，无需完整 RFC4180 解析器。
const MAXN = 25;
const $ = (id) => document.getElementById(id);
const outEl = $('out');
const pwd = new URLSearchParams(location.search).get('password') || '';
// API 调用统一把密码放 X-Admin-Password 头，不拼进 URL
const H = { 'X-Admin-Password': pwd };

function show(x) { outEl.textContent = (typeof x === 'string') ? x : JSON.stringify(x, null, 2); }
function fail(msg) { parsed = null; show(msg); }

function cleanRemark(s) {
  s = String(s == null ? '' : s).replace(/[\\u0000-\\u001F\\u007F#]/g, '').replace(/\\s+/g, '_');
  s = s.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  return s;
}

function canonV6(ip) {
  try { const u = new URL('http://[' + ip + ']'); return u.hostname.slice(1, -1); } catch (e) { return null; }
}

function checkV4(s) {
  if (!/^(?:[0-9]{1,3}\\.){3}[0-9]{1,3}$/.test(s)) return false;
  return s.split('.').every(q => { const n = Number(q); return Number.isInteger(n) && n >= 0 && n <= 255; });
}

// 返回 { ip, family } 或 null
function parseIpField(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  let portFromBrackets = null;
  if (s.startsWith('[')) {
    const m = /^\\[([^\\]]+)\\](?::(\\d+))?$/.exec(s);
    if (!m) return null;
    const ip = m[1].split('%')[0].toLowerCase();
    if (m[2]) portFromBrackets = Number(m[2]);
    const c = canonV6(ip);
    if (!c) return null;
    return { ip: c, family: 'v6', inlinePort: portFromBrackets };
  }
  if (checkV4(s)) return { ip: s, family: 'v4', inlinePort: null };
  const m4 = /^(\\d{1,3}(?:\\.\\d{1,3}){3}):(\\d+)$/.exec(s);
  if (m4) return { ip: m4[1], family: 'v4', inlinePort: Number(m4[2]) };
  if ((s.match(/:/g) || []).length >= 2) {
    const c = canonV6(s);
    if (c) return { ip: c, family: 'v6', inlinePort: null };
  }
  return null;
}

const ALIAS = {
  rank: ['排名','rank'],
  ip: ['ip地址','ip','address','host'],
  regionCode: ['地区码','regioncode','cc','country_code'],
  region: ['地区','region','city','location'],
  latency: ['延迟(ms)','延迟','latency','latencyms','ping'],
  download: ['下载速度(mb/s)','下载速度','download','downloadmbps','speed'],
  port: ['端口','port'],
  type: ['测速类型','type','testtype']
};
const FIXED_ORDER = ['rank','ip','regionCode','region','latency','download','port','type'];

function detectHeader(cells) {
  const low = cells.map(c => c.trim().toLowerCase());
  return low.some(c => c === 'ip地址' || c === 'ip');
}

function buildMap(headerCells) {
  const map = {};
  headerCells.forEach((h, i) => {
    const t = h.trim().toLowerCase();
    for (const k in ALIAS) { if (ALIAS[k].indexOf(t) !== -1) { if (map[k] === undefined) map[k] = i; break; } }
  });
  return map;
}

function parseCsv(text) {
  const errors = [];
  text = String(text || '').replace(/^\\uFEFF/, '');
  const lines = text.split(/\\r?\\n/).filter(l => l.trim() !== '');
  if (!lines.length) { return { items: [], errors: [{ line: 1, reason: '空文件' }] }; }
  let map = {}, start = 0;
  const firstCells = lines[0].split(',');
  if (detectHeader(firstCells)) { map = buildMap(firstCells); start = 1; }
  else { FIXED_ORDER.forEach((k, i) => { map[k] = i; }); }
  const items = [];
  for (let li = start; li < lines.length; li++) {
    const cells = lines[li].split(',').map(c => c.trim());
    const g = (k) => (map[k] === undefined ? '' : (cells[map[k]] || ''));
    const lineNo = li + 1;
    const p = parseIpField(g('ip'));
    if (!p) { errors.push({ line: lineNo, reason: 'IP 非法或无法识别', value: g('ip') }); continue; }
    let port = p.inlinePort;
    if (port === null || port === undefined) port = parseInt(g('port'), 10);
    if (isNaN(port)) port = 443;
    if (!(port >= 1 && port <= 65535)) { errors.push({ line: lineNo, reason: '端口非法: ' + port }); continue; }
    const rankRaw = g('rank');
    const rank = rankRaw === '' ? null : Number(rankRaw);
    const latRaw = g('latency');
    const lat = latRaw === '' ? null : Number(latRaw);
    const dlRaw = g('download');
    const dl = dlRaw === '' ? null : Number(dlRaw);
    items.push({
      seq: items.length + 1,
      rank: (rank !== null && isFinite(rank)) ? rank : null,
      ip: p.ip,
      family: p.family,
      host: p.family === 'v6' ? '[' + p.ip + ']' : p.ip,
      port: port,
      regionCode: g('regionCode'),
      region: g('region'),
      latencyMs: (lat !== null && isFinite(lat)) ? lat : null,
      downloadMbps: (dl !== null && isFinite(dl)) ? dl : null,
      type: g('type'),
      _line: lineNo
    });
  }
  // 排序: 有排名按排名升序；否则按下载速度降序；再否则按延迟升序
  const anyRank = items.some(it => it.rank !== null);
  const anyDl = items.some(it => it.downloadMbps !== null);
  if (anyRank) items.sort((a, b) => (a.rank === null ? Infinity : a.rank) - (b.rank === null ? Infinity : b.rank));
  else if (anyDl) items.sort((a, b) => (b.downloadMbps === null ? -Infinity : b.downloadMbps) - (a.downloadMbps === null ? -Infinity : a.downloadMbps));
  else items.sort((a, b) => (a.latencyMs === null ? Infinity : a.latencyMs) - (b.latencyMs === null ? Infinity : b.latencyMs));
  // 按 ip:port 去重（保留排序靠前者）
  const seen = new Set();
  const deduped = [];
  for (const it of items) {
    const k = it.ip + ':' + it.port;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(it);
  }
  // 截断 25
  const truncated = deduped.length > MAXN;
  const kept = deduped.slice(0, MAXN);
  // 生成备注（属地来自 CSV 的地区码/地区列）
  const used = new Set();
  for (const it of kept) {
    const rc = cleanRemark(it.regionCode);
    const rg = cleanRemark(it.region);
    let base = (it.rank !== null ? it.rank : it.seq) + '-' + rc + '-' + rg;
    base = base.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
    if (!rc && !rg) base = (it.rank !== null ? it.rank : it.seq) + '-UN-UNKNOWN';
    let r = base, n = 2;
    while (used.has(r)) { r = base + '-' + n; n++; }
    used.add(r);
    it.remark = r;
  }
  return { items: kept, errors, truncated };
}

let parsed = null;

function preview(res) {
  const head = '有效条数: ' + res.items.length + (res.truncated ? '（已截断至' + MAXN + '条）' : '（未截断）')
    + '\\n错误行数: ' + res.errors.length + '\\n\\n';
  const body = res.items.map(it => it.host + ':' + it.port + '#' + it.remark).join('\\n');
  const errs = res.errors.length ? ('\\n\\n错误行:\\n' + res.errors.map(e => '第' + e.line + '行: ' + e.reason).join('\\n')) : '';
  show(head + body + errs);
}

async function onText(text) {
  const res = parseCsv(text);
  parsed = res;
  preview(res);
}

$('file').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  try { await onText(await f.text()); } catch (e) { fail('读取文件失败: ' + e); }
});

$('btnUpload').addEventListener('click', async () => {
  if (!parsed || !parsed.items.length) { show('错误: 没有有效条目，请先选择/粘贴 CSV 并确保至少一行合法'); return; }
  const payload = { version: 1, source: 'frontend-csv', items: parsed.items.map(it => ({
    rank: it.rank, ip: it.ip, host: it.host, port: it.port,
    regionCode: it.regionCode, region: it.region,
    latencyMs: it.latencyMs, downloadMbps: it.downloadMbps,
    type: it.type, remark: it.remark
  })) };
  try {
    const r = await fetch('/api/cfip', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, H),
      body: JSON.stringify(payload)
    });
    show(await r.json());
  } catch (e) { show('请求失败: ' + e); }
});

$('btnView').addEventListener('click', async () => {
  try {
    const r = await fetch('/api/cfip', { headers: H });
    show(await r.json());
  } catch (e) { show('请求失败: ' + e); }
});

$('btnClear').addEventListener('click', async () => {
  if (!confirm('确定清空自定义优选IP列表？')) return;
  try {
    const r = await fetch('/api/cfip', { method: 'DELETE', headers: H });
    show(await r.json());
  } catch (e) { show('请求失败: ' + e); }
});

// 粘贴文本即时解析预览（与文件输入二选一）
$('paste').addEventListener('input', async (ev) => {
  const t = ev.target.value;
  if (t.trim()) await onText(t);
});
})();
</script>
</body>
</html>`;
}
''')
src = src.rstrip('\r\n') + '\r\n' + helpers
io.open(PATH, 'w', encoding='utf-8', newline='').write(src)
print('OK patched')
