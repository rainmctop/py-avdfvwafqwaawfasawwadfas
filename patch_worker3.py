#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Restore getLoginPage() into /workspace/_worker.js.

Prior cfip work accidentally overwrote the existing getLoginPage() with a
placeholder page, so the home route threw `getLoginPage is not defined`.
This re-inserts the original function verbatim (from _worker_orig.js) right
after the `// 获取登录页面` marker, before the new cfip page function.
"""
import io

DST = '/workspace/_worker.js'
SRC = '/workspace/_worker_orig.js'

orig = io.open(SRC, 'r', encoding='utf-8', newline='').read()
src = io.open(DST, 'r', encoding='utf-8', newline='').read()

start = orig.index("// 获取登录页面")
next_anchor = "\r\n\r\n/**\r\n * 获取主页内容(密码验证通过后显示)"
end = orig.index(next_anchor, start)
block = orig[start:end]
assert block.rstrip().endswith('}'), 'getLoginPage block does not end with }'
assert block.count('function getLoginPage(') == 1, 'expected exactly one getLoginPage definition'

ins = "// 获取登录页面\r\n"
assert src.count(ins) == 1, 'marker count = %d' % src.count(ins)
src = src.replace(ins, ins + block + "\r\n\r\n", 1)

io.open(DST, 'w', encoding='utf-8', newline='').write(src)
print('restored getLoginPage; block bytes=%d; total bytes=%d' % (len(block), len(src)))
