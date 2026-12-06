(() => {
'use strict';

/* ============================================================ 配置与常量 */
const CFG = Object.assign(
  { api: '/api/cfip', sub: '/', max: 25 },
  (typeof window !== 'undefined' && window.CFIP_CONFIG) || {}
);
const MAX_ITEMS = Number(CFG.max) || 25;
const MAX_FILE_BYTES = 512 * 1024;

const MSG = {
  401: '密码无效或缺失，请检查地址栏中的 password 参数。',
  400: '没有可保存的有效 IP，请查看解析错误列表。',
  413: '数据超过 256 KB，请减少条目后重试。',
  415: '请求格式错误，应为 JSON。',
  500: '服务端未绑定 KV（CFIP_KV），请检查 Workers 设置。',
  network: '无法连接 Worker，请刷新后重试。',
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const $ = (id) => document.getElementById(id);

const el = {
  drop: $('drop'), file: $('file'), fileName: $('fileName'), paste: $('paste'),
  preview: $('preview'), previewSummary: $('previewSummary'), previewTable: $('previewTable'),
  errors: $('errors'), btnSave: $('btnSave'), btnReset: $('btnReset'),
  modeTag: $('modeTag'), currentMeta: $('currentMeta'), filter: $('filter'),
  currentTable: $('currentTable'), empty: $('empty'), btnRefresh: $('btnRefresh'),
  btnClear: $('btnClear'), btnCopySub: $('btnCopySub'), subLink: $('subLink'),
  subDefault: $('subDefault'), undoWrap: $('undoWrap'), btnUndo: $('btnUndo'), status: $('status'),
  btnHome: $('btnHome'), autoInfo: $('autoInfo'), btnRefreshAuto: $('btnRefreshAuto'),
};

const state = {
  password: '',
  authFailed: false,
  currentItems: [],
  defaultCount: 0,
  updatedAt: '',
  autoCount: 0,
  autoUpdatedAt: '',
  autoStale: false,
  filter: '',
  previewItems: [],
  previewErrors: [],
  previewTruncated: false,
  undoItems: null,
};
const previewSort = { sort: null };
const currentSort = { sort: null };
let statusTimer = 0;
let undoTimer = 0;
let pasteTimer = 0;

/* ============================================================ CSV 解析 */
const ALIAS = {
  rank: ['排名', 'rank'],
  ip: ['ip地址', 'ip', 'address', 'host'],
  regionCode: ['地区码', 'regioncode', 'cc', 'country_code'],
  region: ['地区', 'region', 'city', 'location'],
  latency: ['延迟(ms)', '延迟', 'latency', 'latencyms', 'ping'],
  download: ['下载速度(mb/s)', '下载速度', 'download', 'downloadmbps', 'speed'],
  port: ['端口', 'port'],
  type: ['测速类型', 'type', 'testtype'],
};
const FIXED_INDEX = { rank: 0, ip: 1, regionCode: 2, region: 3, latency: 4, download: 5, port: 6, type: 7 };

function detectHeaderLine(line) {
  const cells = String(line).split(',').map((c) => c.trim().toLowerCase());
  return cells.indexOf('ip地址') !== -1 || cells.indexOf('ip') !== -1;
}

function buildHeaderMap(headerCells) {
  const map = {};
  headerCells.forEach((h, i) => {
    const t = String(h).trim().toLowerCase();
    for (const k in ALIAS) {
      if (ALIAS[k].indexOf(t) !== -1) { if (map[k] === undefined) map[k] = i; break; }
    }
  });
  return map;
}

function buildKeyMap(fields) {
  const map = {};
  fields.forEach((h) => {
    const t = String(h).trim().toLowerCase();
    for (const k in ALIAS) {
      if (ALIAS[k].indexOf(t) !== -1) { if (map[k] === undefined) map[k] = h; break; }
    }
  });
  return map;
}

function recordsViaPapa(text, hasHeader) {
  const opts = { skipEmptyLines: 'greedy' };
  if (hasHeader) { opts.header = true; opts.transformHeader = (h) => h.trim(); }
  else { opts.header = false; }
  let res;
  try { res = window.Papa.parse(text, opts) || {}; } catch (e) { res = {}; }
  const data = Array.isArray(res.data) ? res.data : [];
  const records = [];
  if (hasHeader) {
    const fields = (res.meta && res.meta.fields) || [];
    const keyMap = buildKeyMap(fields);
    data.forEach((row, i) => {
      if (!row || typeof row !== 'object') return;
      records.push({
        lineNo: i + 2,
        get: (k) => { const key = keyMap[k]; return key === undefined ? '' : String(row[key] == null ? '' : row[key]).trim(); },
      });
    });
  } else {
    data.forEach((row, i) => {
      const arr = Array.isArray(row) ? row : [];
      records.push({
        lineNo: i + 1,
        get: (k) => { const idx = FIXED_INDEX[k]; return idx === undefined ? '' : String(arr[idx] == null ? '' : arr[idx]).trim(); },
      });
    });
  }
  return records;
}

function recordsManual(text, hasHeader) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const records = [];
  let map = {};
  let start = 0;
  if (hasHeader) { map = buildHeaderMap(lines[0].split(',')); start = 1; }
  for (let li = start; li < lines.length; li++) {
    const cells = lines[li].split(',').map((c) => c.trim());
    const lineNo = li + 1;
    records.push({
      lineNo,
      get: (k) => { const idx = hasHeader ? map[k] : FIXED_INDEX[k]; return idx === undefined ? '' : String(cells[idx] == null ? '' : cells[idx]).trim(); },
    });
  }
  return records;
}

function cleanRemark(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u001F\u007F#]/g, '')
    .replace(/\s+/g, '_')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

function canonV6(ip) {
  try { return new URL('http://[' + ip + ']').hostname.slice(1, -1); }
  catch (e) { return null; }
}

function isV4(s) {
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(s)) return false;
  return s.split('.').every((q) => { const n = Number(q); return Number.isInteger(n) && n >= 0 && n <= 255; });
}

function parseIpField(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (s.charAt(0) === '[') {
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
    if (!m) return null;
    const c = canonV6(m[1].split('%')[0].toLowerCase());
    if (!c) return null;
    return { ip: c, family: 'v6', inlinePort: m[2] ? Number(m[2]) : null };
  }
  if (isV4(s)) return { ip: s, family: 'v4', inlinePort: null };
  const m4 = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/.exec(s);
  if (m4) return { ip: m4[1], family: 'v4', inlinePort: Number(m4[2]) };
  if ((s.match(/:/g) || []).length >= 2) {
    const c = canonV6(s.split('%')[0].toLowerCase());
    if (c) return { ip: c, family: 'v6', inlinePort: null };
  }
  return null;
}

function compareItems(a, b) {
  const ar = a.rank === null ? Infinity : a.rank;
  const br = b.rank === null ? Infinity : b.rank;
  if (ar !== br) return ar - br;
  const ad = a.downloadMbps === null ? -Infinity : a.downloadMbps;
  const bd = b.downloadMbps === null ? -Infinity : b.downloadMbps;
  if (ad !== bd) return bd - ad;
  const al = a.latencyMs === null ? Infinity : a.latencyMs;
  const bl = b.latencyMs === null ? Infinity : b.latencyMs;
  return al - bl;
}

function parseCsv(text) {
  const errors = [];
  text = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  if (!text.trim()) return { items: [], errors: [{ line: 1, reason: '空文件' }], truncated: false };

  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const hasHeader = detectHeaderLine(firstLine);
  const records = (typeof window !== 'undefined' && window.Papa && typeof window.Papa.parse === 'function')
    ? recordsViaPapa(text, hasHeader)
    : recordsManual(text, hasHeader);

  const items = [];
  for (const rec of records) {
    const lineNo = rec.lineNo;
    const p = parseIpField(rec.get('ip'));
    if (!p) { errors.push({ line: lineNo, reason: 'IP 无效' }); continue; }
    let port = p.inlinePort;
    if (port === null || port === undefined) port = parseInt(rec.get('port'), 10);
    if (!Number.isFinite(port)) port = 443;
    if (!(port >= 1 && port <= 65535)) { errors.push({ line: lineNo, reason: '端口无效' }); continue; }

    const rankRaw = rec.get('rank');
    const rank = rankRaw === '' ? null : Number(rankRaw);
    const latRaw = rec.get('latency');
    const lat = latRaw === '' ? null : Number(latRaw);
    const dlRaw = rec.get('download');
    const dl = dlRaw === '' ? null : Number(dlRaw);
    if (dl === 0) { errors.push({ line: lineNo, reason: '测速为 0，已自动排除' }); continue; }

    items.push({
      seq: items.length + 1,
      rank: (rank !== null && Number.isFinite(rank)) ? rank : null,
      ip: p.ip,
      family: p.family,
      host: p.family === 'v6' ? '[' + p.ip + ']' : p.ip,
      port,
      regionCode: rec.get('regionCode'),
      region: rec.get('region'),
      latencyMs: (lat !== null && Number.isFinite(lat)) ? lat : null,
      downloadMbps: (dl !== null && Number.isFinite(dl)) ? dl : null,
      type: rec.get('type'),
    });
  }

  items.sort(compareItems);

  const seen = new Set();
  const deduped = [];
  for (const it of items) {
    const key = it.ip + ':' + it.port;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(it);
  }

  const truncated = deduped.length > MAX_ITEMS;
  const kept = deduped.slice(0, MAX_ITEMS);
  const used = new Set();
  for (const it of kept) {
    const rc = cleanRemark(it.regionCode);
    const rg = cleanRemark(it.region);
    const seq = it.rank !== null ? it.rank : it.seq;
    let base = cleanRemark(seq + '-' + rc + '-' + rg);
    if (!rc && !rg) base = cleanRemark(seq + '-UN-UNKNOWN');
    let r = base;
    let n = 2;
    while (used.has(r)) { r = base + '-' + n; n++; }
    used.add(r);
    it.remark = r;
  }
  return { items: kept, errors, truncated };
}

function toPayloadItem(it) {
  return {
    rank: it.rank === undefined ? null : it.rank,
    ip: it.ip,
    host: it.host,
    port: it.port,
    regionCode: it.regionCode || '',
    region: it.region || '',
    latencyMs: it.latencyMs === undefined ? null : it.latencyMs,
    downloadMbps: it.downloadMbps === undefined ? null : it.downloadMbps,
    type: it.type || '',
    remark: it.remark || '',
  };
}

/* ============================================================ 接口 */
async function api(method, body, url) {
  const headers = {};
  if (state.password) headers['X-Admin-Password'] = state.password;
  const init = { method, headers, cache: 'no-store' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try { res = await fetch(url || CFG.api, init); }
  catch (e) { throw new ApiError(0, MSG.network); }
  if (!res.ok) throw new ApiError(res.status, MSG[res.status] || MSG.network);
  try { return await res.json(); }
  catch (e) { throw new ApiError(res.status, MSG.network); }
}

/* ============================================================ 视图 */
function fmtTime(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function showStatus(message, kind, opts) {
  if (!el.status) return;
  opts = opts || {};
  el.status.textContent = '';
  if (kind === 'ok') {
    const tag = document.createElement('span');
    tag.className = 'tag-ok';
    tag.textContent = '完成';
    el.status.appendChild(tag);
  }
  const span = document.createElement('span');
  span.textContent = message;
  if (kind === 'error') span.className = 'strong';
  el.status.appendChild(span);
  if (opts.link) {
    const a = document.createElement('a');
    a.href = opts.link.href;
    a.textContent = opts.link.text;
    a.rel = 'noreferrer';
    el.status.appendChild(a);
  }
  el.status.classList.add('show');
  clearTimeout(statusTimer);
  if (!opts.persistent) {
    statusTimer = setTimeout(() => el.status.classList.remove('show'), 4000);
  }
}

const COLUMNS = [
  { key: 'rank', label: '排名', type: 'num', sortable: true, get: (it) => it.rank },
  { key: 'addr', label: '地址', type: 'addr', sortable: false, get: (it) => (it.host || it.ip || '') + ':' + (it.port == null ? '' : it.port) },
  { key: 'region', label: '属地', type: 'text', sortable: false, get: (it) => ((it.regionCode ? it.regionCode + ' ' : '') + (it.region || '')).trim() },
  { key: 'latencyMs', label: '延迟(ms)', type: 'num', sortable: true, get: (it) => it.latencyMs },
  { key: 'downloadMbps', label: '下载速度(MB/s)', type: 'num', sortable: true, get: (it) => it.downloadMbps },
  { key: 'remark', label: '备注', type: 'text', sortable: false, get: (it) => it.remark },
];

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeArrow(dir) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '8');
  svg.setAttribute('height', '8');
  svg.setAttribute('viewBox', '0 0 8 8');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', dir === 'asc' ? 'M1 5.5 4 2.5 7 5.5' : 'M1 2.5 4 5.5 7 2.5');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function sortItems(items, sort) {
  const arr = items.slice();
  if (!sort) return arr;
  const col = COLUMNS.find((c) => c.key === sort.key);
  if (!col) return arr;
  const dir = sort.dir === 'desc' ? -1 : 1;
  arr.sort((a, b) => {
    const va = col.get(a);
    const vb = col.get(b);
    const an = va === null || va === undefined || va === '';
    const bn = vb === null || vb === undefined || vb === '';
    if (an && bn) return 0;
    if (an) return 1;
    if (bn) return -1;
    if (col.type === 'num') return (Number(va) - Number(vb)) * dir;
    return String(va).localeCompare(String(vb)) * dir;
  });
  return arr;
}

function renderTable(tableEl, items, sortState, onToggle) {
  if (!tableEl) return;
  const rows = sortItems(items, sortState.sort);
  tableEl.textContent = '';
  const thead = document.createElement('thead');
  const tr = document.createElement('tr');
  COLUMNS.forEach((col) => {
    const th = document.createElement('th');
    th.textContent = col.label;
    if (col.type === 'num') th.classList.add('num');
    const active = !!(sortState.sort && sortState.sort.key === col.key);
    if (col.sortable) {
      th.classList.add('sortable');
      th.tabIndex = 0;
      th.setAttribute('role', 'button');
      th.setAttribute('aria-sort', active ? (sortState.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      th.addEventListener('click', () => onToggle(col.key));
      th.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(col.key); }
      });
    }
    if (active) th.appendChild(makeArrow(sortState.sort.dir));
    tr.appendChild(th);
  });
  thead.appendChild(tr);
  tableEl.appendChild(thead);

  const tbody = document.createElement('tbody');
  rows.forEach((it) => {
    const row = document.createElement('tr');
    COLUMNS.forEach((col) => {
      const td = document.createElement('td');
      if (col.type === 'num') td.classList.add('num');
      if (col.type === 'addr') td.classList.add('addr');
      const v = col.get(it);
      td.textContent = (v === null || v === undefined || v === '') ? '—' : String(v);
      row.appendChild(td);
    });
    tbody.appendChild(row);
  });
  tableEl.appendChild(tbody);
}

function toggleSort(sortState, key) {
  const s = sortState.sort;
  if (s && s.key === key) s.dir = s.dir === 'asc' ? 'desc' : 'asc';
  else sortState.sort = { key, dir: 'asc' };
}

function renderErrors(errors) {
  if (!el.errors) return;
  if (!errors || !errors.length) { el.errors.hidden = true; el.errors.textContent = ''; return; }
  el.errors.hidden = false;
  el.errors.textContent = '';
  errors.slice(0, 50).forEach((e) => {
    const li = document.createElement('li');
    li.textContent = '第 ' + e.line + ' 行：' + e.reason;
    el.errors.appendChild(li);
  });
}

function renderPreview() {
  if (!el.preview) return;
  const items = state.previewItems;
  const show = items.length > 0 || state.previewErrors.length > 0;
  el.preview.hidden = !show;
  if (!show) { if (el.btnSave) el.btnSave.disabled = true; return; }
  const v6 = items.filter((it) => it.family === 'v6').length;
  const v4 = items.length - v6;
  el.previewSummary.textContent = items.length + ' 条有效 · ' + state.previewErrors.length + ' 行错误 · IPv6 ' + v6 + ' / IPv4 ' + v4 + ' · 截断：' + (state.previewTruncated ? '是' : '否');
  renderTable(el.previewTable, items, previewSort, (key) => { toggleSort(previewSort, key); renderPreview(); });
  renderErrors(state.previewErrors);
  if (el.btnSave) el.btnSave.disabled = !(items.length > 0 && state.password && !state.authFailed);
}

function renderCurrent() {
  const q = state.filter.trim().toLowerCase();
  let items = state.currentItems;
  if (q) {
    items = items.filter((it) => {
      const hay = ((it.ip || '') + ' ' + (it.host || '') + ' ' + (it.regionCode || '') + ' ' + (it.region || '')).toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }
  renderTable(el.currentTable, items, currentSort, (key) => { toggleSort(currentSort, key); renderCurrent(); });
  const has = state.currentItems.length > 0;
  if (el.empty) el.empty.hidden = has;
  if (el.modeTag) el.modeTag.hidden = !has;
  if (el.currentMeta) {
    if (has) {
      el.currentMeta.textContent = '自定义列表生效中 · ' + state.currentItems.length + ' 条' + (state.updatedAt ? ' · 更新于 ' + fmtTime(state.updatedAt) : '');
    } else {
      el.currentMeta.textContent = '当前使用内置默认 IP 列表' + (state.defaultCount ? '（' + state.defaultCount + ' 条）' : '') + '。';
    }
  }
  if (el.btnClear) el.btnClear.disabled = !has || !state.password || state.authFailed;
  if (el.filter) el.filter.disabled = !has;
}

function renderAuto() {
  if (!el.autoInfo) return;
  if (!state.password || state.authFailed) {
    el.autoInfo.hidden = true;
    el.autoInfo.textContent = '';
    return;
  }
  const parts = ['自动获取 ' + state.autoCount + ' 条'];
  if (state.autoUpdatedAt) parts.push('更新于 ' + fmtTime(state.autoUpdatedAt));
  if (state.autoStale) parts.push('数据可能已过期，可点「刷新自动源」');
  el.autoInfo.textContent = parts.join(' · ');
  el.autoInfo.hidden = false;
  if (el.btnRefreshAuto) el.btnRefreshAuto.disabled = !state.password || state.authFailed;
}

/* ============================================================ 行为 */
function clearPreview() {
  state.previewItems = [];
  state.previewErrors = [];
  state.previewTruncated = false;
  previewSort.sort = null;
  renderPreview();
  if (el.btnSave) el.btnSave.disabled = true;
}

function applyText(text) {
  const res = parseCsv(text);
  state.previewItems = res.items;
  state.previewErrors = res.errors;
  state.previewTruncated = res.truncated;
  previewSort.sort = null;
  renderPreview();
}

async function handleFile(file) {
  if (!file) return;
  if (el.fileName) el.fileName.textContent = file.name || '已选择文件';
  if (file.size > MAX_FILE_BYTES) {
    showStatus('文件超过 512 KB，请减少条目后重试。', 'error');
    clearPreview();
    return;
  }
  let text;
  try { text = await file.text(); }
  catch (e) { showStatus('读取文件失败，请重试。', 'error'); return; }
  applyText(text);
}

async function loadCurrent(forceRefreshAuto) {
  let ok = true;
  try {
    const data = await api('GET', undefined, forceRefreshAuto ? CFG.api + '?refresh=1' : undefined);
    state.currentItems = Array.isArray(data.items) ? data.items : [];
    state.defaultCount = Number(data.defaultCount) || 0;
    state.updatedAt = data.updatedAt || '';
    state.autoCount = Number(data.autoCount) || 0;
    state.autoUpdatedAt = data.autoUpdatedAt || '';
    state.autoStale = !!data.autoStale;
    state.authFailed = false;
  } catch (e) {
    ok = false;
    state.currentItems = [];
    state.autoCount = 0;
    state.autoUpdatedAt = '';
    state.autoStale = false;
    if (e.status === 401) {
      state.authFailed = true;
      showStatus(MSG[401], 'error');
    } else {
      showStatus(e.message, 'error');
    }
  }
  renderCurrent();
  renderAuto();
  return ok;
}

async function onRefreshAuto() {
  const btn = el.btnRefreshAuto;
  const prev = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '刷新中…'; }
  try {
    const ok = await loadCurrent(true);
    if (ok) showStatus('已刷新自动源：' + state.autoCount + ' 条。', 'ok');
  } finally {
    if (btn) { btn.textContent = prev; btn.disabled = !state.password || state.authFailed; }
  }
}

async function onSave() {
  if (!state.previewItems.length) return;
  const original = el.btnSave.textContent;
  el.btnSave.disabled = true;
  el.btnSave.textContent = '保存中…';
  try {
    const payload = { version: 1, source: 'frontend-csv', items: state.previewItems.map(toPayloadItem) };
    const data = await api('POST', payload);
    const count = data && data.count != null ? data.count : state.previewItems.length;
    showStatus('已保存 ' + count + ' 条，订阅已生效。', 'ok');
    await loadCurrent();
  } catch (e) {
    showStatus(e.message, 'error');
  } finally {
    el.btnSave.textContent = original;
    el.btnSave.disabled = !(state.previewItems.length > 0 && state.password && !state.authFailed);
  }
}

async function onClear() {
  if (!confirm('确定清空自定义列表？订阅将回到内置默认 IP。')) return;
  const prev = state.currentItems.slice();
  try {
    await api('DELETE');
    if (prev.length) {
      state.undoItems = prev;
      if (el.undoWrap) el.undoWrap.hidden = false;
      clearTimeout(undoTimer);
      undoTimer = setTimeout(() => { if (el.undoWrap) el.undoWrap.hidden = true; }, 10000);
    }
    showStatus('已清空自定义列表，订阅已回到内置默认 IP。', 'ok');
    await loadCurrent();
  } catch (e) {
    showStatus(e.message, 'error');
  }
}

async function onUndo() {
  const items = state.undoItems;
  if (!items || !items.length) return;
  try {
    const data = await api('POST', { version: 1, source: 'frontend-csv', items: items.map(toPayloadItem) });
    const count = data && data.count != null ? data.count : items.length;
    showStatus('已恢复 ' + count + ' 条。', 'ok');
    if (el.undoWrap) el.undoWrap.hidden = true;
    clearTimeout(undoTimer);
    await loadCurrent();
  } catch (e) {
    showStatus(e.message, 'error');
  }
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  document.body.removeChild(ta);
  if (!ok) throw new Error('copy failed');
}

async function onCopySub() {
  const url = location.origin + CFG.sub;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      fallbackCopy(url);
    }
    showStatus('订阅地址已复制。', 'ok');
  } catch (e) {
    try { fallbackCopy(url); showStatus('订阅地址已复制。', 'ok'); }
    catch (e2) { showStatus('复制失败，请手动复制：' + url, 'error'); }
  }
}

/* ============================================================ 事件绑定（仅一次） */
function bindEvents() {
  if (el.file) {
    el.file.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) handleFile(f);
    });
  }
  if (el.paste) {
    el.paste.addEventListener('input', () => {
      clearTimeout(pasteTimer);
      pasteTimer = setTimeout(() => {
        const t = el.paste.value;
        if (t.trim()) applyText(t); else clearPreview();
      }, 300);
    });
  }
  if (el.drop) {
    el.drop.addEventListener('dragover', (e) => { e.preventDefault(); el.drop.classList.add('dragover'); });
    el.drop.addEventListener('dragleave', () => el.drop.classList.remove('dragover'));
    el.drop.addEventListener('drop', (e) => {
      e.preventDefault();
      el.drop.classList.remove('dragover');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });
    el.drop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (el.file) el.file.click(); }
    });
  }
  if (el.btnSave) el.btnSave.addEventListener('click', onSave);
  if (el.btnReset) {
    el.btnReset.addEventListener('click', () => {
      if (el.file) el.file.value = '';
      if (el.paste) el.paste.value = '';
      if (el.fileName) el.fileName.textContent = '未选择文件';
      clearPreview();
    });
  }
  if (el.filter) el.filter.addEventListener('input', () => { state.filter = el.filter.value; renderCurrent(); });
  if (el.btnRefresh) el.btnRefresh.addEventListener('click', () => loadCurrent());
  if (el.btnRefreshAuto) el.btnRefreshAuto.addEventListener('click', onRefreshAuto);
  if (el.btnClear) el.btnClear.addEventListener('click', onClear);
  if (el.btnUndo) el.btnUndo.addEventListener('click', onUndo);
  if (el.btnCopySub) el.btnCopySub.addEventListener('click', onCopySub);
}

function initScrollSpy() {
  const links = Array.prototype.slice.call(document.querySelectorAll('.topbar nav a'));
  if (!links.length || !('IntersectionObserver' in window)) return;
  const pairs = [];
  links.forEach((a) => {
    const id = (a.getAttribute('href') || '').replace(/^#/, '');
    const target = id ? document.getElementById(id) : null;
    if (target) pairs.push([target, a]);
  });
  if (!pairs.length) return;
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      links.forEach((l) => l.classList.remove('active'));
      const pair = pairs.find((p) => p[0] === entry.target);
      if (pair) pair[1].classList.add('active');
    });
  }, { rootMargin: '-68px 0px -55% 0px', threshold: 0 });
  pairs.forEach((p) => io.observe(p[0]));
}

/* ============================================================ 启动 */
function init() {
  state.password = new URLSearchParams(location.search).get('password') || '';
  const origin = location.origin;
  if (el.subLink) el.subLink.href = origin + CFG.sub;
  if (el.subDefault) el.subDefault.href = origin + CFG.sub + '?cfip=default';
  if (el.btnHome) el.btnHome.href = '/' + (state.password ? '?password=' + encodeURIComponent(state.password) : '');
  bindEvents();
  initScrollSpy();

  if (!state.password) {
    state.authFailed = true;
    state.currentItems = [];
    showStatus('地址栏缺少 password 参数，无法访问接口。', 'error', { persistent: true, link: { href: '/', text: '返回首页' } });
    renderCurrent();
    renderAuto();
    return;
  }
  loadCurrent();
}

init();
})();
