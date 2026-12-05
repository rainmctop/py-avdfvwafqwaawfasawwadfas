# cfip-ui

CloudflareSpeedTest 优选 IP 的**浏览器端管理前端**，用于配合 Worker 的 `/cfip` 页面。

- 在浏览器里解析 CSV（PapaParse），完成校验、规范化、属地标注、排序去重截断；
- 只把整理后的 JSON `POST` 到 `/api/cfip`，后端轻校验后写入你自己的 KV；
- 订阅 `/{subPath}` 会立即改用这份列表，清空后自动回到内置默认 IP。

架构：`GitHub 仓库(cfip-ui/src/) → GitHub Action 构建 cfip-ui/dist/ → 提交 cfip-ui/dist/ + 创建 Release + purge jsDelivr → Worker 里的 HTML 引用 cdn.jsdelivr.net/gh/<owner>/<repo>@latest/cfip-ui/dist/...`

---

## 一、仓库地址（已填好，共三处）

`CDN_BASE` 里的 `<owner>/<repo>` 必须与你推送的 GitHub 仓库一致，否则页面会加载不到样式/脚本（**现象：页面能打开但没有任何样式与交互**）。本仓库已填为 `rainmctop/py-avdfvwafqwaawfasawwadfas`；如你 fork / 改名，需同步替换以下三处：

| # | 位置 | 说明 |
|---|------|------|
| 1 | 仓库根目录 `_worker.js` 顶部的 `CDN_BASE` 默认值 | 例如 `https://cdn.jsdelivr.net/gh/yourname/yourrepo@latest/cfip-ui/dist` |
| 2 | 仓库根目录 `.github/workflows/publish.yml` 顶部 `env.REPO` | 例如 `yourname/yourrepo` |
| 3 | 仓库根目录 `README.md` 的 Deploy to Cloudflare 徽章链接 | 例如 `https://github.com/yourname/yourrepo` |

> 工作流必须放在仓库根目录的 `.github/workflows/`（GitHub 只识别仓库根的这一路径）。本仓库只有一个，前端源码在 `cfip-ui/` 子目录，不是独立仓库。

> 提示：Worker 端也可用环境变量 `CDN_BASE` 覆盖，把资源固定到某个 tag（见下文第三步）。
>
> 注意：`CDN_BASE` 直接指向 **`cfip-ui/dist` 目录**，页面再拼 `/app.css`、`/cfip.css`、`/cfip.js`、`/vendor/papaparse.min.js` 等。

## 二、首次发布：push 触发构建

1. 新建 GitHub 仓库，把整个仓库推送上去（前端源码在 `cfip-ui/` 子目录，工作流在根目录 `.github/workflows/`）；
2. push 到 `main` 分支（或手动 `workflow_dispatch`）触发 **Build & Publish UI**；
3. 等待 Action 变绿：它会 `npm ci` → `npm run build` 生成 `cfip-ui/dist/` → 把 `cfip-ui/dist/` 提交回 `main` → 创建 `v1.0.<run_number>` Release → purge jsDelivr。

> **必须先有 Release 再访问页面**：jsDelivr 的 `@latest` 解析为「最新 GitHub Release 对应 tag 的仓库文件」。没有 Release 时 `@latest` 会 404。
>
> 构建产物 `cfip-ui/dist/` 由 Action 生成并提交，**请勿手写**。

## 三、绑定 KV 并访问页面

1. 在 Cloudflare Workers 项目中创建 KV 命名空间；
2. 在 **Settings → Variables → KV Namespace Bindings** 绑定，变量名必须是 `CFIP_KV`；
3. 访问 `https://你的域名/cfip?password=你的密码`（密码即 Worker 的 `PASSWORD`）。

如需强一致（避免 jsDelivr 缓存最长约 12 小时），可将 Worker 环境变量 `CDN_BASE` 固定为某个 tag，例如 `https://cdn.jsdelivr.net/gh/yourname/yourrepo@v1.0.42/cfip-ui/dist`。

## 四、一键部署到 Cloudflare

仓库根目录已包含 [`wrangler.toml`](../wrangler.toml)：`main = "_worker.js"`，并声明了**不带 `id`** 的 `CFIP_KV` 绑定——部署时 Cloudflare / Wrangler 会自动创建 KV 命名空间并绑定，无需手工建库。

- 仓库根目录的 `README.md` 放了一个 **Deploy to Cloudflare** 徽章，点击即可从本仓库克隆、自动创建 KV 并部署 Worker；
- 徽章链接里的 `OWNER/REPO` 记得替换为你的仓库（见第一节第 3 处）；
- 部署完成后访问 `/cfip?password=你的密码` 即可打开优选 IP 管理页；
- 敏感值（`PASSWORD`、`UUID`/`SECRET`）请用 Secret（控制台或 `wrangler secret put`）设置，不要写进 `wrangler.toml`。

---

## 本地开发

```bash
npm ci
npm run build   # 生成 dist/
```

`cfip-ui/dist/` 结构：`cfip.css` / `cfip.js`（`/cfip` 页）、`app.css` / `app.js`（登录页与主页，均为 esbuild 压缩 IIFE / 压缩 CSS）、`vendor/papaparse.min.js`（从 `node_modules` 复制，精确锁版 `5.4.1`，不引用 npm CDN）。

## 目录

```
仓库根
├─ .github/workflows/publish.yml   # 仓库根：唯一工作流入口（构建 cfip-ui/ 并发布）
├─ _worker.js                      # Worker（内嵌 /cfip 页面，引用 jsDelivr 资源）
└─ cfip-ui/                        # 前端源码（子目录，非独立仓库）
   ├─ src/
   │  ├─ cfip.css            # /cfip 页样式
   │  ├─ cfip.js             # /cfip 页逻辑（IIFE）
   │  ├─ app.css             # 登录页 / 主页样式（cfip 设计范式）
   │  └─ app.js              # 登录页 / 主页交互（toast / 复制 / 退出）
   ├─ scripts/build.mjs      # esbuild 构建脚本
   ├─ package.json           # papaparse 精确锁版 + esbuild
   ├─ package-lock.json      # Action 用 npm ci
   ├─ dist/                  # 由 Action 生成并提交，勿手写
   │  ├─ cfip.css
   │  ├─ cfip.js
   │  ├─ app.css
   │  ├─ app.js
   │  └─ vendor/papaparse.min.js
   └─ README.md
```

## 后端契约

- 鉴权：请求头 `X-Admin-Password`（页面从自身 URL 的 `?password=` 读取，密码不拼进 API URL）；
- `POST /api/cfip` 请求体：`{ version, source, items[] }`，`items[]` 每项含 `rank/ip/host/port/regionCode/region/latencyMs/downloadMbps/type/remark`；
- `GET /api/cfip` 返回 `customCount / defaultCount / updatedAt / items`；
- `DELETE /api/cfip` 清空自定义列表；
- KV 键：`cfip:custom:v1`，单用户、不区分账号，仅凭密码访问。

## 许可证

GPL 2.0
