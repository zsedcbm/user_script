# 油猴脚本集合

适用于 Tampermonkey / Violentmonkey 等用户脚本管理器的用户脚本集合，包含百度网盘与夸克网盘的批量转存助手，以及外链自动跳转脚本。

网盘转存的核心能力：当分享目录中的文件/文件夹数量超过网盘单次转存限制时，自动递归拆分并按批次转存，同时支持只选择分享中的某个子文件夹作为转存范围。

## 脚本列表

| 文件 | 名称 | 适用站点 | 核心对象 |
| --- | --- | --- | --- |
| [baidu-transfer-helper-fixed.user.js](baidu-transfer-helper-fixed.user.js) | 百度网盘批量转存助手（跨浏览器版）`1.0.3` | `https://pan.baidu.com/*` | `globalThis.BaiduTransferCore` |
| [quark-transfer-helper.user.js](quark-transfer-helper.user.js) | 夸克网盘批量转存助手（跨浏览器版）`1.0.0` | `https://pan.quark.cn/*` | `globalThis.QuarkTransferCore` |
| [external-link-auto-redirect.user.js](external-link-auto-redirect.user.js) | 外链自动跳转 `0.5.0` | `link.csdn.net`、`link.juejin.cn`、`link.zhihu.com`、`jianshu.com`、`jump.bdimg.com`、`gitee.com`、`c.pc.qq.com`、`leetcode.cn`、`hd.nowcoder.com`、`docs.qq.com`、`kdocs.cn`、`linux.do` 等 | - |

三个脚本均为单文件、零依赖，无构建步骤。

## 安装

1. 浏览器安装 Tampermonkey 或 Violentmonkey 扩展。
2. 打开扩展管理面板，新建脚本，将对应 `.user.js` 文件内容完整粘贴后保存；或在扩展中直接导入本地文件。
3. 打开对应网盘网站并登录。页面右侧会出现圆形「批存」悬浮按钮，点击展开操作面板。
4. 外链自动跳转脚本安装后无需额外配置，访问支持的跳转站点或 linux.do 帖子页时自动生效。

## 使用说明

1. 确保已登录对应网盘（脚本复用当前页面的登录 Cookie）。
2. 粘贴分享链接，按需填写提取码；如果在分享页内打开，链接和 `pwd` 会自动带入。
3. 填写「保存目录」（可留空表示根目录 `/`，如 `/资料`），目录会自动规范化并过滤 `.`、`..`。
4. 可选：「选择文件夹」会以目录树形式浏览分享内容，将转存范围限定为某个子文件夹；修改链接或提取码后已选范围会重置。
5. 点击「开始转存」，面板下方日志区实时显示进度，完成后刷新网盘文件列表查看结果。

输入过的链接、提取码、保存目录会按站点保存在 `localStorage`（`bpth-form-v1` / `qph-form-v1`），成功转存后会清空链接和提取码。

## 工作原理

### 百度网盘

- 解析分享链接（`/s/1...` 或 `surl` 参数），需要提取码时先调用 `/share/verify` 校验。
- 获取分享页 HTML，兼容新版 `locals-data` JSON 与旧版 `locals.mset(...)` 两种格式，解析出 `shareid`、`share_uk`、`bdstoken` 及文件列表。
- 按每批 100 个调用 `/share/transfer` 转存；遇到 errno `111`/`1504` 限流时退避重试（最多 12 次）。
- 遇到 errno `12`（超出单次转存数量限制）时：多项则对半拆分递归转存；单项目录则通过 `/share/list` 逐页列出子项，在目标目录下创建同名子目录后递归转存其内容。
- 目标目录不存在时通过 `/api/list` 检测并通过 `/api/create` 创建。

### 夸克网盘

- 解析分享 ID 与链接中的提取码（`pwd=` 或「提取码/密码」），通过 `/share/sharepage/token` 获取 `stoken`。
- 通过 `/share/sharepage/detail` 分页（每页 100）读取分享目录，每个条目保留 `fid` 与 `share_fid_token`。
- 先校验登录状态（`/account/info`）并定位/创建保存目录（`/file/info/path_list`、`/file`），目录 fid 会缓存。
- 每批最多 100 项调用 `/share/sharepage/save` 提交转存任务，再轮询 `/1/clouddrive/task` 等待完成（最多 200 次，间隔约 600ms）。
- 遇到数量限制错误（code `41014` 或对应错误文案）时：多项则对半拆分递归；单项目录则创建同名子目录、列出分享内子项后递归转存（最大递归深度 20）。
- 常见错误码（`41007` 提取码错误、`41008` 需要提取码、`31001` 未登录、`32003` 容量不足等）会转换为中文提示。

## 自定义

脚本以 UMD 风格暴露核心类，便于在控制台或测试环境中单独调用：

```js
const transfer = new BaiduTransferCore.BaiduPanTransfer({
  destination: "/资料",
  onProgress: console.log,
  // 可选：batchSize、maxRetries、fetch
});
await transfer.run("https://pan.baidu.com/s/1xxxx", "提取码", { scope: null });

const quark = new QuarkTransferCore.QuarkPanTransfer({
  destination: "/资料",
  onProgress: console.log,
  // 可选：batchSize、pageSize、pollInterval、maxPolls、maxSplitDepth、fetch
});
await quark.run("https://pan.quark.cn/s/xxxx", "提取码", { scope: null });
```

`scope` 传入选中的目录对象即可只转存该文件夹。

## 外链自动跳转

- 传统中转页（CSDN、掘金、知乎、简书、贴吧、码云、QQ、LeetCode、牛客等）：打开中转页后自动解析 `target` / `url` / `pfurl` 等参数（贴吧从页面元素读取），提示「正在跳转」并在 0.5 秒后跳转到目标地址。
- 腾讯文档 / 金山文档：点击表格（如腾讯文档「个人成长站」、金山文档 `kdocs.cn/l/...`）内的链接时，站点会先打开中转页（腾讯文档 `docs.qq.com/scenario/link.html?url=<encoded>`、金山文档 `www.kdocs.cn/office/link?target=<encoded>`）。脚本在 `document-start` 阶段接管 `window.open` 与链接点击，解包后直接打开目标页，不经过中转页；若仍落到中转页则立即 `location.replace` 到目标地址（无提示、无延时）。
- linux.do：帖子内的外链由站点弹「打开外部链接」确认框。脚本在 `document-start` 阶段以捕获模式接管站外 `http(s)` 链接的 `pointerdown` / `mousedown` / `pointerup` / `mouseup` / `click` 事件，直接在新标签页打开目标地址；同时兼容 `/clicks/track?url=...` 形式的中转链接与中转页。
- 兜底处理：若站点仍然弹出了外链确认框，脚本会监听 DOM 变化并自动点击其中的「继续」按钮。
- linux.do 上仅接管站外链接：站内链接、`linux.do` / `ldstatic.com` 域名、图片灯箱（`.lightbox`）、下载链接以及 `mailto:` 等非 `http(s)` 协议均保持站点默认行为。

## 注意事项

- 脚本仅在前台顶层页面生效（iframe 内不会重复注入）。
- 依赖两个网盘的网页端接口与当前登录状态，网站改版、接口变更或风控策略调整都可能导致脚本失效。
- 高频转存可能触发限流或账号限制，脚本已内置重试与退避，但请合理控制使用频率，并遵守对应平台的服务条款。
- 脚本在本地浏览器运行，不会将分享链接、Cookie 等信息发送到第三方服务器。
- 外链自动跳转脚本依赖各站点现有的中转页/确认框结构，站点改版后可能需要同步调整选择器。
