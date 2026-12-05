// Local functional test for the cfip feature in _worker.js (Node 20).
import fs from 'node:fs';

let src = fs.readFileSync('/workspace/_worker.js', 'utf8');
src = src.replace(
  "let connect = (await import(atob('Y2xvdWRmbGFyZTpzb2NrZXRz'))).connect;",
  "let connect = () => { throw new Error('no sockets in test'); };"
);
// expose internals for testing
src += '\nexport { getCfipPage, cfipValidateItems, cfipCanonicalIp, getEffectiveCfipList, handleCfipApi, DEFAULT_CFIP, CFIP_KV_KEY };\n';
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

// ================= 1. /cfip page auth =================
let res = await req('GET', '/cfip?password=' + PASSWORD);
check('GET /cfip correct pw -> 200 html', res.status === 200 && (res.headers.get('Content-Type') || '').includes('text/html'));
const pageHtml = await res.text();
check('page has no style tags', !/<style|style=|link rel=.stylesheet/i.test(pageHtml));
check('page has file input/buttons/pre/textarea',
  pageHtml.includes('type="file"') && pageHtml.includes('<button') && pageHtml.includes('<pre') && pageHtml.includes('<textarea'));

res = await req('GET', '/cfip?password=wrong');
check('GET /cfip wrong pw -> 401 text', res.status === 401 && (await res.text()) === 'unauthorized');

res = await req('GET', '/cfip');
check('GET /cfip no pw -> 401', res.status === 401);

// header auth on page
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

// raw array body compat
res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify([{ ip: '1.2.3.4', port: 8443, regionCode: 'HKG' }]) });
j = await res.json();
check('POST bare array ok, v4 host plain, remark fallback', j.ok && j.items[0].host === '1.2.3.4' && j.items[0].port === 8443 && /^1-HKG/.test(j.items[0].remark), JSON.stringify(j.items));

// re-upload 20-item list
await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) });

// truncation >25
const many = Array.from({ length: 30 }, (_, i) => ({ ip: `2a06:98c1:31${(i % 9)}::a${i}`, port: 443, remark: 'r' + i }));
res = await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: many }) });
j = await res.json();
check('POST 30 -> truncated true count 25', j.ok && j.count === 25 && j.truncated === true);

// restore sample
await req('POST', '/api/cfip', { headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) });

// ================= 5. subscription =================
const SUB = '100816'.repeat(0) + 'abcdef-sub-path'; // arbitrary
async function getSub(query = '') {
  const r = await worker.fetch(new Request('https://w.dev/' + SUB + query, { headers: A }), { CFIP_KV, PASSWORD, SUB_PATH: SUB }, { waitUntil() {} });
  const t = await r.text();
  return { status: r.status, links: Buffer.from(t, 'base64').toString('utf8') };
}
let s = await getSub();
check('sub auto -> custom ipv6 nodes with brackets',
  s.status === 200 &&
  s.links.includes('vless://') &&
  s.links.includes('@[2a06:98c1:3106:df59:f9eb:2c3b:fd63:35a0]:443?encryption=none&security=tls'),
  s.links.slice(0, 200));
check('sub contains vless node for first ip', s.links.includes('vless://228541a5-6710-487c-9087-1d555583b789@[2a06:98c1:3106:df59:f9eb:2c3b:fd63:35a0]:443?encryption=none&security=tls'), s.links.slice(0, 200));
check('sub contains trojan node too', s.links.includes('trojan://') && s.links.includes('@[2a06:98c1:3106:df59:f9eb:2c3b:fd63:35a0]:443?security=tls'));
check('node names end with -vless/-trojan and LAX remark present', decodeURIComponent(s.links).includes('-LAX-洛杉矶-vless') && decodeURIComponent(s.links).includes('-LAX-洛杉矶-trojan'));
check('path param preserved', s.links.includes('path=%2F%3Fed%3D2560'));

s = await getSub('?cfip=default');
check('cfip=default -> original default list', s.links.includes('@cf.duun.eu.cc:443') && !s.links.includes('[2a06:98c1:3106'));

s = await getSub('?cfip=merge');
{
  const lines = s.links.split('\n');
  const firstIdx = lines.findIndex(l => l.includes('[2a06:98c1:3106:df59'));
  const defIdx = lines.findIndex(l => l.includes('@cf.duun.eu.cc'));
  check('cfip=merge -> custom before default', firstIdx >= 0 && defIdx > firstIdx);
}

// DELETE -> fallback default
res = await req('DELETE', '/api/cfip', { headers: A });
j = await res.json();
check('DELETE -> cleared message', j.ok === true && j.message === 'custom cfip cleared');
s = await getSub();
check('after delete sub falls back to defaults', s.links.includes('@cf.duun.eu.cc:443') && !s.links.includes('[2a06:98c1:3106'));

// KV corrupted -> still 200 with defaults
store.set(mod.CFIP_KV_KEY, '{broken json');
s = await getSub();
check('corrupt KV -> sub still 200 defaults', s.status === 200 && s.links.includes('@cf.duun.eu.cc'));
store.delete(mod.CFIP_KV_KEY);

// KV not bound -> sub works, api 500
res = await worker.fetch(new Request('https://w.dev/api/cfip', { method: 'POST', headers: { ...A, 'Content-Type': 'application/json' }, body: '{"items":[]}' }), { PASSWORD }, { waitUntil() {} });
j = await res.json();
check('no KV binding POST -> 500 configured error', res.status === 500 && j.error === 'KV binding CFIP_KV is not configured');
s = await (async () => { const r = await worker.fetch(new Request('https://w.dev/' + SUB, { headers: A }), { PASSWORD, SUB_PATH: SUB }, { waitUntil() {} }); return { status: r.status, links: Buffer.from(await r.text(), 'base64').toString('utf8') }; })();
check('no KV binding sub still works', s.status === 200 && s.links.includes('@cf.duun.eu.cc'));

// ================= 6. untouched routes =================
res = await req('GET', '/health');
check('/health unchanged', res.status === 200 && (await res.text()) === '{"ok":true}');
res = await req('POST', '/api/v1/session', { headers: { 'Content-Type': 'application/octet-stream' }, body: 'x' });
check('/api/v1/session POST not shadowed by cfip route (TG reply status)', [400,404,500].includes(res.status) && !(res.headers.get('Content-Type')||'').includes('json'));
res = await worker.fetch(new Request('https://w.dev/', {}), { CFIP_KV, PASSWORD }, { waitUntil() {} });
check('home page still served', res.status === 200);

// ================= 7. backend validators =================
check('canonicalize mixed-case v6', mod.cfipCanonicalIp('2A06:98C1:0000:0000:0000:0000:0000:0001').ip === '2a06:98c1::1');
check('reject zone-id weird but keep simple', mod.cfipCanonicalIp('fe80::1%eth0').ip === 'fe80::1');
check('reject bad v4', mod.cfipCanonicalIp('256.1.1.1') === null);
check('reject hostname', mod.cfipCanonicalIp('example.com') === null);

// ================= 8. frontend parser (run page JS logic in Node with DOM stubs) =================
const scriptSrc = pageHtml.match(/<script>([\s\S]*)<\/script>/)[1];
const listeners = {};
const els = {
  file: { files: [], addEventListener: (t, f) => { listeners.file = f; } },
  paste: { value: '', addEventListener: (t, f) => { listeners.paste = f; } },
  btnUpload: { addEventListener: (t, f) => { listeners.btnUpload = f; } },
  btnView: { addEventListener: (t, f) => { listeners.btnView = f; } },
  btnClear: { addEventListener: (t, f) => { listeners.btnClear = f; } },
  out: { textContent: '' },
};
globalThis.document = { getElementById: (id) => els[id] };
globalThis.location = { search: '?password=' + PASSWORD };
const posted = [];
globalThis.fetch = async (u, o) => {
  posted.push({ u, o });
  if (o && o.method === 'POST') {
    const r = await worker.fetch(new Request('https://w.dev' + u, { method: 'POST', headers: o.headers, body: o.body }), { CFIP_KV, PASSWORD }, { waitUntil() {} });
    return r;
  }
  return new Response('{}');
};
globalThis.confirm = () => false;
new Function(scriptSrc)();

const csv = fs.readFileSync('/workspace/sample.csv', 'utf8');
listeners.paste({ target: { value: csv } });
await new Promise(r => setTimeout(r, 0));
const previewOut = els.out.textContent;
check('FE preview: 20 valid, 0 errors, not truncated', previewOut.startsWith('有效条数: 20（未截断）\n错误行数: 0'), previewOut.slice(0, 80));
check('FE preview: bracketed v6 hosts + remarks', previewOut.includes('[2a06:98c1:3106:df59:f9eb:2c3b:fd63:35a0]:443#1-LAX-洛杉矶') && previewOut.includes('#20-LAX-洛杉矶'));

await listeners.btnUpload();
const postCall = posted.find(p => p.u === '/api/cfip' && p.o.method === 'POST');
check('FE upload posts JSON to /api/cfip with header pw', !!postCall && postCall.o.headers['X-Admin-Password'] === PASSWORD && JSON.parse(postCall.o.body).items.length === 20);
check('FE upload response shown in <pre>', els.out.textContent.includes('"count": 20'), els.out.slice(0, 120));

// FE edge cases: no-header CSV, inline ports, dedupe+truncate
listeners.paste({ target: { value: '1,1.2.3.4:8443,HKG,香港,10,5,443,x\n2,[2a06::beef]:8043,LAX,洛杉矶,9,6,443,x\n3,1.2.3.4,HKG,香港,8,7,443,x' } });
await new Promise(r => setTimeout(r, 0));
check('FE: inline ports & dedupe by ip:port', els.out.textContent.includes('1.2.3.4:8443#1-HKG-香港') && els.out.textContent.includes('[2a06::beef]:8043#2-LAX-洛杉矶') && els.out.textContent.includes('有效条数: 2'), els.out.textContent.slice(0, 200));

listeners.paste({ target: { value: '排名,IP地址,地区码,地区,延迟(ms),下载速度(MB/s),端口,测速类型\n1,bad ip,,,-1,,,\n2,2001:db8::1,,,5,1,443,' } });
await new Promise(r => setTimeout(r, 0));
check('FE: invalid line reported, unknown region fallback', els.out.textContent.includes('第2行') && els.out.textContent.includes('[2001:db8::1]:443#2-UN-UNKNOWN'), els.out.textContent.slice(0, 250));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
