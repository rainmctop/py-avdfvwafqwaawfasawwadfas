// Local functional test for the cfip feature (Node 20+).
//  - worker side: /cfip page (CDN shell), /api/cfip JSON API, subscription fallback
//  - frontend side: runs the real built bundle cfip-ui/dist/cfip.js against a DOM stub
import fs from 'node:fs';

let src = fs.readFileSync('/workspace/_worker.js', 'utf8');
src = src.replace(
  "let connect = (await import(atob('Y2xvdWRmbGFyZTpzb2NrZXRz'))).connect;",
  "let connect = () => { throw new Error('no sockets in test'); };"
);
src += '\nexport { getCfipPageHtml, cdnBase, cfipValidateItems, cfipCanonicalIp, getEffectiveCfipList, handleCfipApi, DEFAULT_CFIP, CFIP_KV_KEY };\n';
fs.writeFileSync('/workspace/_worker_test.mjs', src);

const mod = await import('/workspace/_worker_test.mjs');
const worker = mod.default;

// ---- fake KV
const store = new Map();
const CFIP_KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
};

const PASSWORD = 'testpass123';
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra ?? ''); }
}

async function req(method, path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  const r = new Request('https://w.dev' + path, { method, headers, body: opts.body });
  return await worker.fetch(r, { CFIP_KV, PASSWORD }, { waitUntil() {} });
}

// ================= 1. /cfip page (CDN shell) =================
let res = await req('GET', '/cfip?password=' + PASSWORD);
check('GET /cfip correct pw -> 200 html', res.status === 200 && (res.headers.get('Content-Type') || '').includes('text/html; charset=utf-8'));
check('security headers: no-store / no-referrer / nosniff',
  res.headers.get('Cache-Control') === 'no-store' &&
  res.headers.get('Referrer-Policy') === 'no-referrer' &&
  res.headers.get('X-Content-Type-Options') === 'nosniff',
  JSON.stringify({ c: res.headers.get('Cache-Control'), r: res.headers.get('Referrer-Policy'), n: res.headers.get('X-Content-Type-Options') }));
const pageHtml = await res.text();
check('page carries <meta name="referrer" content="no-referrer">', pageHtml.includes('<meta name="referrer" content="no-referrer">'));
check('page password never injected', !pageHtml.includes(PASSWORD));
check('page has noscript fallback', /<noscript>[\s\S]*需要启用 JavaScript[\s\S]*<\/noscript>/.test(pageHtml));
check('page has no inline <style> / style attr', !/<style[\s>]|style=/i.test(pageHtml));
check('page injects window.CFIP_CONFIG', /window\.CFIP_CONFIG=\{"api":"\/api\/cfip","sub":"\/[^"]*","max":25\};/.test(pageHtml));
// external URL audit: only cdn.jsdelivr.net/gh/OWNER/REPO@latest/cfip-ui/dist/... (plus the preconnect origin)
const urls = (pageHtml.match(/https?:\/\/[^"'\s)>]+/g) || []);
check('external URLs only jsDelivr gh@latest/cfip-ui/dist', urls.length > 0 && urls.every((u) =>
  u === 'https://cdn.jsdelivr.net' || /^https:\/\/cdn\.jsdelivr\.net\/gh\/[^/]+\/[^/@]+@latest\/cfip-ui\/dist\//.test(u)), JSON.stringify(urls));
check('cdn refs: css + papaparse vendor + cfip.js', pageHtml.includes('/dist/cfip.css') && pageHtml.includes('/dist/vendor/papaparse.min.js') && pageHtml.includes('/dist/cfip.js'));
check('all outbound anchors rel="noreferrer"', (pageHtml.match(/<a\b[^>]*>/g) || []).filter((a) => a.includes('target=')).every((a) => a.includes('rel="noreferrer"')));
check('page has required control ids', ['drop', 'file', 'paste', 'preview', 'previewTable', 'errors', 'btnSave', 'currentTable', 'btnClear', 'btnUndo', 'status', 'subLink'].every((id) => pageHtml.includes('id="' + id + '"')));
check('cdnBase default + env override',
  mod.cdnBase({}) === 'https://cdn.jsdelivr.net/gh/rainmctop/py-avdfvwafqwaawfasawwadfas@latest/cfip-ui/dist' &&
  mod.cdnBase({ CDN_BASE: 'https://cdn.jsdelivr.net/gh/a/b@v9/' }) === 'https://cdn.jsdelivr.net/gh/a/b@v9');

res = await req('GET', '/cfip?password=wrong');
check('GET /cfip wrong pw -> 401 text', res.status === 401 && (await res.text()) === 'unauthorized');
res = await req('GET', '/cfip');
check('GET /cfip no pw -> 401', res.status === 401);
res = await req('GET', '/cfip', { headers: { 'X-Admin-Password': PASSWORD } });
check('GET /cfip via X-Admin-Password -> 200', res.status === 200);
res = await req('GET', '/cfip', { headers: { Authorization: 'Bearer ' + PASSWORD } });
check('GET /cfip via Bearer -> 200', res.status === 200);

// ================= 2. /api/cfip unauthorized =================
res = await req('POST', '/api/cfip', { headers: { 'Content-Type': 'application/json' }, body: '{}' });
check('POST /api/cfip noauth -> 401', res.status === 401);
res = await req('GET', '/api/cfip');
check('GET /api/cfip noauth -> 401', res.status === 401);
res = await req('DELETE', '/api/cfip');
check('DELETE /api/cfip noauth -> 401', res.status === 401);

// ================= 3. content-type / bad json / all invalid =================
const A = { 'X-Admin-Password': PASSWORD };
res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'text/plain' }, body: 'x' });
check('POST wrong CT -> 415', res.status === 415);
res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: '{bad json' });
check('POST bad JSON -> 400', res.status === 400);
res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [{ ip: 'not-an-ip' }, { ip: '999.1.1.1' }] }) });
check('POST all invalid ips -> 400 no valid ip', res.status === 400 && (await res.json()).error === 'no valid ip');

// ================= 4. sample payload (20 IPv6) POST/GET/DELETE =================
const sampleCsvIps = [
  '2a06:98c1:3106:df59:f9eb:2c3b:fd63:35a0','2803:f800:50:c12:5ef6:ce92:eef8:37be',
  '2606:4700:e:a889:c9f6:b67e:cc8b:ca9b','2a06:98c1:3120:1525:9fb7:3e66:5f6:e26c',
  '2606:4700:3023:894d:cda4:ef12:765b:4421','2606:4700:3001:67e8:7ea4:40a0:8f22:35b2',
  '2a06:98c1:3120:4507:cf9c:81e6:b805:def9','2606:4700:3022:a34d:d94b:7e68:6d3b:a35e',
  '2a06:98c1:3100:8cba:46a3:8109:85b2:4876','2606:4700:3007:2870:cd55:baf2:3b38:f52c',
  '2a06:98c1:3120:23d:7438:219f:9abc:bf20','2a06:98c1:3120:941c:8cd5:a486:e6d0:588',
  '2606:4700:d1:ca15:e862:7d2c:c01c:daba','2a06:98c1:3106:a36e:12cf:c060:a7d4:193c',
  '2606:4700:3001:a438:7057:e63e:aca5:f043','2a06:98c1:3104:1db7:5d78:efcb:6d08:3a69',
  '2a06:98c1:3107:9ff7:d2b9:2850:c3c4:21cc','2a06:98c1:3120:1ae7:b933:4c21:aa3c:6779',
  '2a06:98c1:3106:e7de:8b40:1ff0:fb04:7ba7','2a06:98c1:3107:59f8:ead1:a0a8:2f3d:d7c2',
];
const items = sampleCsvIps.map((ip, i) => ({
  rank: i + 1, ip, host: '[' + ip + ']', port: 443,
  regionCode: 'LAX', region: '洛杉矶', latencyMs: 180 + i * 0.1, downloadMbps: 4 - i * 0.1,
  type: '完全测速', remark: `${i + 1}-LAX-洛杉矶`,
}));
res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 1, source: 'frontend-csv', items }) });
let j = await res.json();
check('POST 20 items -> 200 count 20 truncated false', res.status === 200 && j.ok === true && j.count === 20 && j.max === 25 && j.truncated === false, JSON.stringify(j).slice(0, 200));
check('backend recomputed host brackets', j.items[0].host === '[' + sampleCsvIps[0] + ']');

res = await req('GET', '/api/cfip', { headers: A });
j = await res.json();
check('GET /api/cfip -> customCount 20 defaultCount>0', j.ok && j.customCount === 20 && j.defaultCount > 0 && j.items.length === 20);

res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify([{ ip: '1.2.3.4', port: 8443, regionCode: 'HKG' }]) });
j = await res.json();
check('POST bare array ok, v4 host plain, remark fallback', j.ok && j.items[0].host === '1.2.3.4' && j.items[0].port === 8443 && /^1-HKG/.test(j.items[0].remark), JSON.stringify(j.items));

await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) });

const many = Array.from({ length: 30 }, (_, i) => ({ ip: `2a06:98c1:31${(i % 9)}::a${i}`, port: 443, remark: 'r' + i }));
res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: many }) });
j = await res.json();
check('POST 30 -> truncated true count 25', j.ok && j.count === 25 && j.truncated === true);

await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) });

// ================= 5. subscription =================
const SUB = 'abcdef-sub-path';
async function getSub(query = '') {
  const r = await worker.fetch(new Request('https://w.dev/' + SUB + query, { headers: A }), { CFIP_KV, PASSWORD, SUB_PATH: SUB }, { waitUntil() {} });
  const t = await r.text();
  return { status: r.status, links: Buffer.from(t, 'base64').toString('utf8') };
}
let s = await getSub();
check('sub auto -> custom ipv6 nodes with brackets',
  s.status === 200 && s.links.includes('vless://') &&
  s.links.includes('@[2a06:98c1:3106:df59:f9eb:2c3b:fd63:35a0]:443?encryption=none&security=tls'),
  s.links.slice(0, 200));
check('sub contains trojan node too', s.links.includes('trojan://') && s.links.includes('@[2a06:98c1:3106:df59:f9eb:2c3b:fd63:35a0]:443?security=tls'));
check('node names end with -vless/-trojan and LAX remark present', decodeURIComponent(s.links).includes('-LAX-洛杉矶-vless') && decodeURIComponent(s.links).includes('-LAX-洛杉矶-trojan'));

s = await getSub('?cfip=default');
check('cfip=default -> original default list', s.links.includes('@cf.duun.eu.cc:443') && !s.links.includes('[2a06:98c1:3106'));

s = await getSub('?cfip=merge');
{
  const lines = s.links.split('\n');
  const firstIdx = lines.findIndex((l) => l.includes('[2a06:98c1:3106:df59'));
  const defIdx = lines.findIndex((l) => l.includes('@cf.duun.eu.cc'));
  check('cfip=merge -> custom before default', firstIdx >= 0 && defIdx > firstIdx);
}

res = await req('DELETE', '/api/cfip', { headers: A });
j = await res.json();
check('DELETE -> cleared message', j.ok === true && j.message === 'custom cfip cleared');
s = await getSub();
check('after delete sub falls back to defaults', s.links.includes('@cf.duun.eu.cc:443') && !s.links.includes('[2a06:98c1:3106'));

store.set(mod.CFIP_KV_KEY, '{broken json');
s = await getSub();
check('corrupt KV -> sub still 200 defaults', s.status === 200 && s.links.includes('@cf.duun.eu.cc'));
store.delete(mod.CFIP_KV_KEY);

res = await worker.fetch(new Request('https://w.dev/api/cfip', { method: 'POST', headers: { ...A, 'Content-Type': 'application/json' }, body: '{"items":[]}' }), { PASSWORD }, { waitUntil() {} });
j = await res.json();
check('no KV binding POST -> 500 configured error', res.status === 500 && j.error === 'KV binding CFIP_KV is not configured');

// ================= 6. untouched routes =================
res = await req('GET', '/health');
check('/health unchanged', res.status === 200 && (await res.text()) === '{"ok":true}');
res = await req('POST', '/api/v1/session', { headers: { 'Content-Type': 'application/octet-stream' }, body: 'x' });
check('/api/v1/session POST not shadowed by cfip route', [400, 404, 500].includes(res.status) && !(res.headers.get('Content-Type') || '').includes('json'));
res = await worker.fetch(new Request('https://w.dev/', {}), { CFIP_KV, PASSWORD }, { waitUntil() {} });
check('home page still served', res.status === 200);

// ================= 7. backend validators =================
check('canonicalize mixed-case v6', mod.cfipCanonicalIp('2A06:98C1:0000:0000:0000:0000:0000:0001').ip === '2a06:98c1::1');
check('reject zone-id weird but keep simple', mod.cfipCanonicalIp('fe80::1%eth0').ip === 'fe80::1');
check('reject bad v4', mod.cfipCanonicalIp('256.1.1.1') === null);
check('reject hostname', mod.cfipCanonicalIp('example.com') === null);

// =====================================================================
// 8. frontend: run the real built dist/cfip.js against a DOM stub
// =====================================================================
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeEl(tag) {
  return {
    tagName: tag, children: [], _text: '', _value: '', _class: '', _attrs: {},
    style: {}, listeners: {}, hidden: false, disabled: false, tabIndex: 0,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); },
    },
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    setAttribute(k, v) { this._attrs[k] = v; }, getAttribute(k) { return this._attrs[k]; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    focus() {}, select() {}, click() { (this.listeners.click || []).forEach((f) => f({})); },
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
    set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; },
    get className() { return this._class; }, set className(v) { this._class = v; },
    get value() { return this._value; }, set value(v) { this._value = v; },
    get href() { return this._attrs.href; }, set href(v) { this._attrs.href = v; },
    get rel() { return this._attrs.rel; }, set rel(v) { this._attrs.rel = v; },
    set innerHTML(v) { throw new Error('innerHTML must not be used'); },
  };
}

const IDS = ['drop', 'file', 'fileName', 'paste', 'preview', 'previewSummary', 'previewTable',
  'errors', 'btnSave', 'btnReset', 'modeTag', 'currentMeta', 'filter', 'currentTable', 'empty',
  'btnRefresh', 'btnClear', 'btnCopySub', 'subLink', 'subDefault', 'undoWrap', 'btnUndo', 'status'];

// load PapaParse once, keep a detached reference
const papaSrc = fs.readFileSync('/workspace/cfip-ui/dist/vendor/papaparse.min.js', 'utf8');
new Function(papaSrc)();
const PapaImpl = globalThis.Papa;
try { delete globalThis.Papa; } catch (e) { globalThis.Papa = undefined; }

const bundleSrc = fs.readFileSync('/workspace/cfip-ui/dist/cfip.js', 'utf8');

function boot({ papa = false, confirmAnswer = true, search = '?password=' + PASSWORD } = {}) {
  const els = {};
  IDS.forEach((id) => { els[id] = makeEl(id); });
  els.file.files = [];
  els.btnSave.disabled = true; // mirrors the `disabled` attribute in the page HTML
  const fetches = [];

  globalThis.window = globalThis;
  globalThis.window.CFIP_CONFIG = { api: '/api/cfip', sub: '/link', max: 25 };
  globalThis.Papa = papa ? PapaImpl : undefined;
  globalThis.document = {
    getElementById: (id) => els[id] || null,
    createElement: (t) => makeEl(t),
    createElementNS: (ns, t) => makeEl(t),
    querySelectorAll: () => [],
    body: makeEl('body'),
    execCommand: () => true,
  };
  globalThis.location = { search, origin: 'https://w.dev' };
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true, writable: true });
  globalThis.confirm = () => confirmAnswer;
  globalThis.fetch = async (u, o) => {
    fetches.push({ u, o });
    return worker.fetch(new Request('https://w.dev' + u, {
      method: (o && o.method) || 'GET',
      headers: (o && o.headers) || {},
      body: o && o.body,
    }), { CFIP_KV, PASSWORD, SUB_PATH: 'link' }, { waitUntil() {} });
  };

  new Function(bundleSrc)();
  return { els, fetches };
}

async function feed(els, text, wait = 350) {
  els.paste.value = text;
  els.paste.listeners.input.forEach((f) => f({}));
  await sleep(wait);
}

const csv = fs.readFileSync('/workspace/sample.csv', 'utf8');

// 8a. primary closed loop (no Papa -> manual parser)
{
  store.clear();
  await req('DELETE', '/api/cfip', { headers: A }); // ensure clean
  const { els, fetches } = boot({ papa: false });
  await sleep(20); // let init()+loadCurrent() settle
  check('FE before input: no preview yet', els.previewSummary.textContent === '');
  await feed(els, csv);
  check('FE preview summary 20/0/截断:否',
    els.previewSummary.textContent === '20 条有效 · 0 行错误 · IPv6 20 / IPv4 0 · 截断：否', els.previewSummary.textContent);
  check('FE table rendered with 20 data rows', els.previewTable.children.length === 2); // thead + tbody
  check('FE save enabled', els.btnSave.disabled === false);

  const get1 = fetches.find((f) => f.u === '/api/cfip' && (!f.o || !f.o.method || f.o.method === 'GET'));
  check('FE fired initial GET /api/cfip', !!get1);

  await els.btnSave.click();
  await sleep(30);
  const post = fetches.find((f) => f.u === '/api/cfip' && f.o && f.o.method === 'POST');
  check('FE POST JSON with password header + 20 items',
    !!post && post.o.headers['X-Admin-Password'] === PASSWORD && JSON.parse(post.o.body).items.length === 20 &&
    JSON.parse(post.o.body).source === 'frontend-csv' && JSON.parse(post.o.body).version === 1);
  check('FE status shows 已保存 20 条', els.status.textContent.includes('已保存 20 条，订阅已生效。'), els.status.textContent);
  check('FE current list shows 20 + mode tag visible',
    els.modeTag.hidden === false && els.currentMeta.textContent.includes('自定义列表生效中 · 20 条'), els.currentMeta.textContent);

  // clear -> undo within 10s
  await els.btnClear.click();
  await sleep(30);
  const del = fetches.find((f) => f.u === '/api/cfip' && f.o && f.o.method === 'DELETE');
  check('FE DELETE issued', !!del);
  check('FE empty state + undo offered', els.empty.hidden === false && els.undoWrap.hidden === false);
  await els.btnUndo.click();
  await sleep(30);
  const posts = fetches.filter((f) => f.u === '/api/cfip' && f.o && f.o.method === 'POST');
  check('FE undo re-POSTed 20 items', posts.length === 2 && JSON.parse(posts[1].o.body).items.length === 20, String(posts.length));
  check('FE after undo mode tag back', els.modeTag.hidden === false && els.currentMeta.textContent.includes('20 条'));

  // filter + sort stacking
  els.filter.value = '洛杉矶';
  els.filter.listeners.input.forEach((f) => f({}));
  check('FE filter by 属地 keeps rows and derives from current', els.currentTable.children.length === 2);
}

// 8b. Papa vs manual produce identical results
{
  store.clear();
  const a = boot({ papa: false });
  await sleep(20);
  await feed(a.els, csv);
  const manualSummary = a.els.previewSummary.textContent;
  const manualBody = a.els.previewTable.textContent;

  const b = boot({ papa: true });
  await sleep(20);
  await feed(b.els, csv);
  const papaSummary = b.els.previewSummary.textContent;
  const papaBody = b.els.previewTable.textContent;

  check('FE manual summary == papa summary', manualSummary === papaSummary, manualSummary + ' | ' + papaSummary);
  check('FE manual table == papa table', manualBody === papaBody);
}

// 8c. edge cases + file guard
{
  store.clear();
  const { els } = boot({ papa: false });
  await sleep(20);

  await feed(els, '1,1.2.3.4:8443,HKG,香港,10,5,443,x\n2,[2a06::beef]:8043,LAX,洛杉矶,9,6,443,x\n3,1.2.3.4,HKG,香港,8,7,443,x');
  check('FE inline ports kept & dedupe by ip:port (8443 != 443 -> 3 kept)',
    els.previewTable.textContent.includes('1.2.3.4:8443') && els.previewTable.textContent.includes('[2a06::beef]:8043') &&
    els.previewTable.textContent.includes('1.2.3.4:443') &&
    els.previewSummary.textContent.includes('3 条有效'), els.previewSummary.textContent);

  await feed(els, '排名,IP地址,地区码,地区,延迟(ms),下载速度(MB/s),端口,测速类型\n1,bad ip,,,-1,,,\n2,2001:db8::1,,,5,1,443,');
  check('FE invalid line reported + UN-UNKNOWN fallback',
    els.errors.textContent.includes('第 2 行：IP 无效') && els.previewTable.textContent.includes('2-UN-UNKNOWN'), els.errors.textContent);

  await feed(els, '排名,IP地址,地区码,地区,延迟(ms),下载速度(MB/s),端口,测速类型\n1,1.2.3.4,HKG,香港,10,0,443,x\n2,1.2.3.5,HKG,香港,11,1,443,x');
  check('FE download=0 auto-excluded (kept 1, error 1)',
    els.previewTable.textContent.includes('1.2.3.5') && !els.previewTable.textContent.includes('1.2.3.4') &&
    els.errors.textContent.includes('第 2 行：测速为 0，已自动排除') &&
    els.previewSummary.textContent.includes('1 条有效') && els.previewSummary.textContent.includes('1 行错误'),
    els.previewSummary.textContent + ' | ' + els.errors.textContent);

  await feed(els, '排名,IP地址\n1,not-an-ip\n2,also-bad');
  check('FE all-invalid -> save disabled', els.btnSave.disabled === true);

  // oversize file rejected without parsing
  els.file.files = [{ name: 'big.csv', size: 600 * 1024, text: async () => csv }];
  els.file.listeners.change.forEach((f) => f({ target: els.file }));
  await sleep(20);
  check('FE >512KB rejected with error + save disabled',
    els.status.textContent.includes('文件超过 512 KB') && els.btnSave.disabled === true, els.status.textContent);
}

// 8d. missing password -> persistent banner + disabled actions
{
  const { els } = boot({ papa: false, search: '' });
  await sleep(20);
  check('FE missing password -> persistent notice + save disabled',
    els.status.textContent.includes('地址栏缺少 password 参数，无法访问接口。') &&
    els.btnSave.disabled === true && els.btnClear.disabled === true, els.status.textContent);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
