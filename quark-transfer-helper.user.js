// ==UserScript==
// @name         夸克网盘批量转存助手（跨浏览器版）
// @namespace    quark-transfer-helper
// @version      1.0.0
// @description  自动递归拆分并转存超过数量限制的夸克网盘分享目录，支持选择指定文件夹缩小转存范围
// @match        https://pan.quark.cn/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.QuarkTransferCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const API_BASE = "https://drive-pc.quark.cn";
  const PAN_BASE = "https://pan.quark.cn";
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  class QuarkPanError extends Error {
    constructor(message, options = {}) {
      super(message);
      this.name = "QuarkPanError";
      this.code = options.code;
      this.status = options.status;
      this.response = options.response;
    }
  }

  function normalizeDestination(input = "") {
    const value = String(input).trim();
    if (!value || value === "/") return "";
    const parts = value
      .replace(/\\/g, "/")
      .split("/")
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.some((part) => part === "." || part === "..")) {
      throw new QuarkPanError("保存目录不能包含 . 或 ..");
    }
    return `/${parts.join("/")}`;
  }

  function extractShareInfo(input) {
    if (!input) return { pwdId: null, passcode: "" };
    let value = String(input).trim();
    try {
      value = decodeURIComponent(value);
    } catch (_) {}
    const idMatch = value.match(/\/s\/([0-9a-zA-Z_-]+)/);
    if (!idMatch) return { pwdId: null, passcode: "" };
    const pwdMatch = value.match(/[?&#]pwd=([0-9a-zA-Z]+)/i) || value.match(/(?:提取码|密码|pwd)\s*[:：]?\s*([0-9a-zA-Z]{4,8})/i);
    return { pwdId: idMatch[1], passcode: pwdMatch ? pwdMatch[1] : "" };
  }

  function describeQuarkError(data) {
    const code = Number(data?.code);
    const message = String(data?.message || data?.errmsg || "").trim();
    if (code === 41007) return "提取码错误";
    if (code === 41008) return "分享需要提取码，请填写提取码";
    if (code === 31001) return "未检测到夸克网盘登录状态，请先登录";
    if (code === 32003) return `夸克网盘容量不足${message ? `：${message}` : ""}`;
    if (message && !/^ok$/i.test(message)) return message;
    const fallback = {
      41001: "分享链接已失效",
      41004: "分享链接已失效",
      41006: "分享不存在或已失效"
    };
    return fallback[code] || `夸克网盘错误 ${code}`;
  }

  function isQuarkLimitError(error) {
    if (!error) return false;
    if (Number(error.code || 0) === 41014) return true;
    const message = String(error.message || "");
    return /单次转存文件个数超出|文件个数超出限制|超出用户等级限制|转存数量超限|41014/.test(message);
  }

  function randomDt() {
    return Math.floor((1 + Math.random() * 4) * 60 * 1000);
  }

  function nowSeconds() {
    return Date.now() / 1000;
  }

  class QuarkPanTransfer {
    constructor(options = {}) {
      this.fetch = options.fetch || globalThis.fetch.bind(globalThis);
      this.onProgress = options.onProgress || (() => {});
      this.apiBase = options.apiBase || API_BASE;
      this.panBase = options.panBase || PAN_BASE;
      this.batchSize = options.batchSize || 100;
      this.pageSize = options.pageSize || 100;
      this.pollInterval = options.pollInterval ?? 600;
      this.maxPolls = options.maxPolls ?? 200;
      this.maxSplitDepth = options.maxSplitDepth ?? 20;
      this.destination = normalizeDestination(options.destination || "");
      this.pwdId = null;
      this.stoken = null;
      this.shareTitle = "";
      this.items = [];
      this.directories = [];
      this.files = [];
      this.dirCache = { "": "0", "/": "0" };
    }

    progress(message) {
      this.onProgress(String(message));
    }

    buildQuery(params) {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) search.set(key, String(value));
      }
      return search.toString();
    }

    async request(path, options = {}) {
      const query = options.query ? `?${this.buildQuery(options.query)}` : "";
      const init = {
        method: options.method || "GET",
        credentials: "include",
        headers: {}
      };
      if (options.body !== undefined) {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }
      let response;
      try {
        response = await this.fetch(`${this.apiBase}${path}${query}`, init);
      } catch (error) {
        throw new QuarkPanError(`网络请求失败：${error.message || error}`);
      }
      const text = await response.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch (_) {
        data = text;
      }
      if (data && typeof data === "object" && data.code !== undefined && Number(data.code) !== 0) {
        throw new QuarkPanError(describeQuarkError(data), {
          code: Number(data.code),
          status: Number(data.status || response.status),
          response: data
        });
      }
      if (!response.ok) {
        const message = data && typeof data === "object" ? describeQuarkError(data) : `HTTP ${response.status}`;
        throw new QuarkPanError(`网络请求失败：${message}`, { status: response.status, response: data });
      }
      if (!data || typeof data !== "object") {
        throw new QuarkPanError("夸克网盘返回了无法识别的内容");
      }
      return data;
    }

    async checkLogin() {
      let response;
      try {
        response = await this.fetch(`${this.panBase}/account/info?fr=pc&platform=pc`, { credentials: "include" });
      } catch (error) {
        throw new QuarkPanError(`网络请求失败：${error.message || error}`);
      }
      let data = null;
      try {
        data = await response.json();
      } catch (_) {}
      const info = data && data.data;
      if (!info || typeof info !== "object" || Object.keys(info).length === 0) {
        throw new QuarkPanError("未检测到夸克网盘登录状态，请先登录");
      }
      return info;
    }

    async getShareToken(pwdId, passcode) {
      const data = await this.request("/1/clouddrive/share/sharepage/token", {
        method: "POST",
        query: { pr: "ucpro", fr: "pc", uc_param_str: "" },
        body: { pwd_id: pwdId, passcode: passcode || "" }
      });
      const stoken = data?.data?.stoken;
      if (!stoken) throw new QuarkPanError("获取分享凭证失败，请检查链接和提取码");
      return {
        stoken,
        title: data.data.title || "",
        author: data.data.author?.nick_name || ""
      };
    }

    async listShareDirectory(pdirFid = "0") {
      const result = [];
      for (let page = 1; ; page += 1) {
        const data = await this.request("/1/clouddrive/share/sharepage/detail", {
          query: {
            pr: "ucpro", fr: "pc", uc_param_str: "",
            pwd_id: this.pwdId, stoken: this.stoken, pdir_fid: pdirFid,
            force: 0, _page: page, _size: this.pageSize,
            _fetch_banner: 0, _fetch_share: 0, _fetch_total: 1,
            _sort: "file_type:asc,updated_at:desc", ver: 2
          }
        });
        const list = Array.isArray(data?.data?.list) ? data.data.list : [];
        for (const item of list) {
          result.push({
            id: item.fid,
            name: item.file_name,
            isDirectory: Boolean(item.dir),
            token: item.share_fid_token || "",
            size: item.size || 0
          });
        }
        const total = Number(data?.metadata?._total ?? data?.metadata?._count ?? list.length);
        if (list.length < this.pageSize || result.length >= total) return result;
      }
    }

    async loadShare(input, passcode = "") {
      const info = extractShareInfo(input);
      if (!info.pwdId) throw new QuarkPanError("无法从输入内容中识别夸克网盘分享链接");
      const effectivePasscode = String(passcode || "").trim() || info.passcode;
      const share = await this.getShareToken(info.pwdId, effectivePasscode);
      this.pwdId = info.pwdId;
      this.stoken = share.stoken;
      this.shareTitle = share.title;
      this.items = await this.listShareDirectory("0");
      if (!this.items.length) throw new QuarkPanError("分享为空或已失效");
      this.directories = this.items.filter((item) => item.isDirectory);
      this.files = this.items.filter((item) => !item.isDirectory);
      return {
        pwdId: this.pwdId,
        stoken: this.stoken,
        title: this.shareTitle,
        items: this.items,
        directories: this.directories,
        files: this.files
      };
    }

    async findFidByPath(path) {
      try {
        const data = await this.request("/1/clouddrive/file/info/path_list", {
          method: "POST",
          query: { pr: "ucpro", fr: "pc" },
          body: { file_path: [path], namespace: "0" }
        });
        const list = Array.isArray(data?.data) ? data.data : [];
        return list[0]?.fid || null;
      } catch (error) {
        if (error.code === 31001 || error.status === 401) throw error;
        return null;
      }
    }

    async ensureDirectoryFid(path) {
      const normalized = normalizeDestination(path);
      if (!normalized) return "0";
      if (this.dirCache[normalized]) return this.dirCache[normalized];
      let fid = await this.findFidByPath(normalized);
      if (!fid) {
        let createError = null;
        try {
          const data = await this.request("/1/clouddrive/file", {
            method: "POST",
            query: { pr: "ucpro", fr: "pc", uc_param_str: "" },
            body: { pdir_fid: "0", file_name: "", dir_path: normalized, dir_init_lock: false }
          });
          fid = data?.data?.fid || "";
        } catch (error) {
          if (error.code === 31001 || error.status === 401) throw error;
          createError = error;
        }
        if (!fid) fid = await this.findFidByPath(normalized);
        if (!fid) throw createError || new QuarkPanError(`创建保存目录失败：${normalized}`);
      }
      this.dirCache[normalized] = fid;
      return fid;
    }

    async waitTask(taskId) {
      for (let retry = 0; retry < this.maxPolls; retry += 1) {
        const data = await this.request("/1/clouddrive/task", {
          query: {
            pr: "ucpro", fr: "pc", uc_param_str: "",
            task_id: taskId, retry_index: retry,
            __dt: randomDt(), __t: nowSeconds()
          }
        });
        const task = data?.data || {};
        const status = Number(task.status);
        if (status === 2) return data;
        if (status === 3) {
          const message = task.message || task.fail_message || (data.message && !/^ok$/i.test(data.message) ? data.message : "");
          throw new QuarkPanError(message || "转存任务执行失败", {
            code: Number(task.code || data.code || 0),
            status: Number(data.status || 0),
            response: data
          });
        }
        await sleep(this.pollInterval + Math.floor(Math.random() * 200));
      }
      throw new QuarkPanError("转存任务处理超时，请稍后刷新网盘查看结果");
    }

    async saveItems(items, toPdirFid) {
      const data = await this.request("/1/clouddrive/share/sharepage/save", {
        method: "POST",
        query: {
          pr: "ucpro", fr: "pc", uc_param_str: "", app: "clouddrive",
          __dt: randomDt(), __t: nowSeconds()
        },
        body: {
          fid_list: items.map((item) => item.id),
          fid_token_list: items.map((item) => item.token),
          to_pdir_fid: toPdirFid,
          pwd_id: this.pwdId,
          stoken: this.stoken,
          pdir_fid: "0",
          scene: "link"
        }
      });
      const taskId = data?.data?.task_id;
      if (!taskId) throw new QuarkPanError("未获取到转存任务，请稍后重试", { response: data });
      return this.waitTask(taskId);
    }

    joinPath(base, name) {
      const dir = normalizeDestination(base);
      return `${dir}/${name}`.replace(/\/+/g, "/");
    }

    async transferItems(items, targetFid, destinationPath = this.destination) {
      if (!items.length) return;
      for (let index = 0; index < items.length; index += this.batchSize) {
        const batch = items.slice(index, index + this.batchSize);
        await this.transferChunk(batch, targetFid, destinationPath, 0);
      }
    }

    async transferChunk(items, targetFid, destinationPath, depth = 0) {
      if (!items.length) return;
      if (depth > this.maxSplitDepth) throw new QuarkPanError("目录层级过深，已停止拆分转存");
      try {
        await this.saveItems(items, targetFid);
        this.progress(`已转存 ${items.length} 项到 ${destinationPath || "/"}`);
        return;
      } catch (error) {
        if (!isQuarkLimitError(error)) throw error;
        if (items.length > 1) {
          const middle = Math.floor(items.length / 2);
          this.progress(`转存数量超过限制，拆分处理：${items.length} 项 → ${middle} + ${items.length - middle}`);
          await this.transferChunk(items.slice(0, middle), targetFid, destinationPath, depth + 1);
          await this.transferChunk(items.slice(middle), targetFid, destinationPath, depth + 1);
          return;
        }
        const item = items[0];
        if (!item.isDirectory) {
          throw new QuarkPanError(`文件「${item.name}」转存失败，数量限制无法继续拆分`, {
            code: error.code,
            response: error.response
          });
        }
        this.progress(`文件夹「${item.name}」超过转存限制，正在进入文件夹逐项转存…`);
        const childDestination = this.joinPath(destinationPath, item.name);
        const childFid = await this.ensureDirectoryFid(childDestination);
        const children = await this.listShareDirectory(item.id);
        if (!children.length) {
          this.progress(`文件夹「${item.name}」为空，已创建空目录`);
          return;
        }
        await this.transferChunk(children, childFid, childDestination, depth + 1);
      }
    }

    async resolveScope(scope) {
      if (!scope || scope.id == null) return null;
      if (scope.token && scope.stoken && scope.stoken === this.stoken) {
        return { id: scope.id, name: scope.name, isDirectory: true, token: scope.token };
      }
      const path = Array.isArray(scope.path) ? scope.path.filter(Boolean) : [];
      if (path.length) {
        let parentFid = "0";
        let current = null;
        for (const name of path) {
          const children = await this.listShareDirectory(parentFid);
          const found = children.find((item) => item.isDirectory && item.name === name);
          if (!found) {
            current = null;
            break;
          }
          current = found;
          parentFid = found.id;
        }
        if (current) return current;
      }
      if (scope.token) return { id: scope.id, name: scope.name, isDirectory: true, token: scope.token };
      throw new QuarkPanError("所选文件夹已失效，请重新选择");
    }

    async transferScope(scope = null) {
      await this.checkLogin();
      if (!this.items.length) throw new QuarkPanError("分享为空或已失效");
      const selected = await this.resolveScope(scope);
      this.progress("正在准备保存目录…");
      const targetFid = await this.ensureDirectoryFid(this.destination);
      if (selected) {
        const pathLabel = Array.isArray(scope?.path) && scope.path.length ? `/${scope.path.join("/")}` : selected.name;
        this.progress(`转存范围：${pathLabel}`);
        await this.transferChunk([selected], targetFid, this.destination, 0);
        this.progress("全部转存完成");
        return { items: 1, scope: pathLabel, destination: this.destination || "/" };
      }
      this.progress(`发现 ${this.directories.length} 个文件夹、${this.files.length} 个文件`);
      await this.transferItems(this.items, targetFid, this.destination);
      this.progress("全部转存完成");
      return { directories: this.directories.length, files: this.files.length, destination: this.destination || "/" };
    }

    async run(input, passcode = "", options = {}) {
      this.progress("正在读取分享信息…");
      const loaded = await this.loadShare(input, passcode);
      if (loaded.title) this.progress(`已读取分享「${loaded.title}」`);
      return this.transferScope(options.scope || null);
    }
  }

  return {
    QuarkPanError,
    QuarkPanTransfer,
    extractShareInfo,
    normalizeDestination,
    describeQuarkError,
    isQuarkLimitError
  };
});


(function () {
  "use strict";
  if (window.top !== window.self || document.getElementById("qph-launcher")) return;
  const { QuarkPanTransfer, normalizeDestination, extractShareInfo } = globalThis.QuarkTransferCore;
  const STORAGE_KEY = "qph-form-v1";
  let running = false;

  const style = document.createElement("style");
  style.textContent = `
    #qph-launcher{position:fixed;right:22px;bottom:92px;z-index:2147483646;width:52px;height:52px;border:0;border-radius:50%;background:linear-gradient(135deg,#2878ff,#74a9ff);color:#fff;font:700 15px/1 sans-serif;box-shadow:0 10px 28px #1c5fdc66;cursor:pointer}
    #qph-panel{all:initial;position:fixed;right:22px;bottom:155px;z-index:2147483647;width:390px;box-sizing:border-box;padding:18px;border:1px solid #d9e1ed;border-radius:15px;background:#f7f9fc;color:#172033;box-shadow:0 18px 55px #15244744;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}
    #qph-panel *{box-sizing:border-box}#qph-panel[hidden]{display:none}#qph-panel h2{margin:0 28px 4px 0;font-size:17px}#qph-panel .sub{margin:0 0 13px;color:#6b768a;font-size:12px}#qph-close{position:absolute;right:12px;top:10px;border:0;background:transparent;color:#647087;font-size:23px;cursor:pointer}
    #qph-panel label{display:block;margin:10px 0 5px;color:#344057;font-size:12px;font-weight:700}#qph-panel textarea,#qph-panel input{display:block;width:100%;margin-top:5px;border:1px solid #cdd6e4;border-radius:8px;padding:9px 10px;background:#fff;color:#172033;font:12px/1.45 inherit;outline:none;resize:vertical}#qph-panel textarea:focus,#qph-panel input:focus{border-color:#2878ff;box-shadow:0 0 0 3px #2878ff18}
    #qph-panel .row{display:grid;grid-template-columns:1fr 1.5fr;gap:9px}
    #qph-panel .scope-title{display:block;margin:10px 0 5px;color:#344057;font-size:12px;font-weight:700}
    #qph-panel .scope-row{display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid #cdd6e4;border-radius:8px;padding:6px 8px 6px 10px;background:#fff}
    #qph-scope{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#344057;font:12px/1.4 inherit}
    #qph-scope.picked{color:#1c5fdc;font-weight:700}
    #qph-browse{flex:none;border:1px solid #2878ff;border-radius:7px;padding:6px 9px;background:#fff;color:#2878ff;font:700 12px/1 inherit;cursor:pointer}
    #qph-browse:disabled{opacity:.5;cursor:not-allowed}
    #qph-browser{margin-top:9px;border:1px solid #cdd6e4;border-radius:9px;background:#fff;overflow:hidden}
    #qph-browser[hidden]{display:none}
    #qph-crumb{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:7px 9px;border-bottom:1px solid #e6ebf3;background:#f2f6fc;color:#344057;font:12px/1.5 inherit}
    #qph-crumb button{border:0;background:transparent;padding:0;color:#2878ff;font:inherit;cursor:pointer}
    #qph-crumb .sep{color:#9aa7ba}
    #qph-list{max-height:190px;overflow:auto;padding:4px}
    #qph-list .item{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;border:0;border-radius:6px;padding:6px 8px;background:transparent;color:#172033;font:12px/1.4 inherit;text-align:left;cursor:pointer}
    #qph-list .item:hover{background:#eef4ff}
    #qph-list .item.file{color:#8792a5;cursor:default}
    #qph-list .item.file:hover{background:transparent}
    #qph-list .name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #qph-list .tag{flex:none;color:#8792a5;font-size:11px}
    #qph-list .empty{padding:10px;color:#8792a5;font-size:12px;text-align:center}
    #qph-browser-btns{display:flex;gap:8px;padding:8px 9px;border-top:1px solid #e6ebf3;background:#fafbfe}
    #qph-pick{flex:1;border:0;border-radius:7px;padding:8px;background:#2878ff;color:#fff;font:700 12px/1 inherit;cursor:pointer}
    #qph-browser-cancel{flex:none;border:1px solid #cdd6e4;border-radius:7px;padding:8px 10px;background:#fff;color:#536178;font:12px/1 inherit;cursor:pointer}
    #qph-start{width:100%;margin-top:13px;border:0;border-radius:9px;padding:11px;background:#2878ff;color:#fff;font:700 13px/1 inherit;cursor:pointer}#qph-start:disabled{background:#9bacbf;cursor:not-allowed}#qph-status{margin-top:11px;max-height:150px;overflow:auto;border:1px solid #dce3ed;border-radius:8px;padding:9px;background:#fff;color:#536178;font:12px/1.55 inherit;white-space:pre-wrap}#qph-status:empty{display:none}
  `;
  document.documentElement.appendChild(style);

  const launcher = document.createElement("button");
  launcher.id = "qph-launcher";
  launcher.type = "button";
  launcher.textContent = "批存";
  launcher.title = "夸克网盘批量转存";

  const panel = document.createElement("section");
  panel.id = "qph-panel";
  panel.hidden = true;
  panel.innerHTML = `
    <button id="qph-close" type="button" aria-label="关闭">×</button>
    <h2>夸克网盘批量转存</h2><p class="sub">自动递归拆分超过数量限制的分享目录，支持选择文件夹</p>
    <label>分享链接<textarea id="qph-url" rows="3" placeholder="https://pan.quark.cn/s/..."></textarea></label>
    <div class="row"><label>提取码<input id="qph-password" maxlength="8" placeholder="可留空"></label><label>保存目录<input id="qph-destination" placeholder="/ 或 /资料"></label></div>
    <span class="scope-title">转存范围（可选，缩小批量保存范围）</span>
    <div class="scope-row"><span id="qph-scope">整个分享</span><button id="qph-browse" type="button">选择文件夹</button></div>
    <section id="qph-browser" hidden>
      <div id="qph-crumb"></div>
      <div id="qph-list"></div>
      <div id="qph-browser-btns"><button id="qph-pick" type="button">转存整个分享</button><button id="qph-browser-cancel" type="button">取消</button></div>
    </section>
    <button id="qph-start" type="button">开始转存</button><div id="qph-status"></div>
  `;
  document.documentElement.append(launcher, panel);

  const byId = (id) => panel.querySelector(`#${id}`);
  const urlInput = byId("qph-url");
  const passwordInput = byId("qph-password");
  const destinationInput = byId("qph-destination");
  const startButton = byId("qph-start");
  const status = byId("qph-status");
  const scopeText = byId("qph-scope");
  const browseButton = byId("qph-browse");
  const browser = byId("qph-browser");
  const crumb = byId("qph-crumb");
  const listEl = byId("qph-list");
  const pickButton = byId("qph-pick");
  const cancelButton = byId("qph-browser-cancel");
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  urlInput.value = saved.url || (/\/s\/[0-9a-zA-Z]+/.test(location.href) ? location.href : "");
  passwordInput.value = saved.password || extractShareInfo(location.href).passcode || "";
  destinationInput.value = saved.destination || "";

  let browseTransfer = null;
  let browseSig = "";
  let browseLoading = false;
  let browserTrail = [];
  let browserFrames = [];
  let selectedDirectory = null;

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      url: urlInput.value.trim(), password: passwordInput.value.trim(), destination: destinationInput.value.trim()
    }));
  }
  function log(message) {
    const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    status.textContent += `${status.textContent ? "\n" : ""}[${time}] ${message}`;
    status.scrollTop = status.scrollHeight;
  }
  function inputSig() {
    return `${urlInput.value.trim()}|${passwordInput.value.trim()}`;
  }
  function resetScope() {
    selectedDirectory = null;
    browseTransfer = null;
    browseSig = "";
    browserTrail = [];
    browserFrames = [];
    browser.hidden = true;
    renderScope();
  }
  function renderScope() {
    scopeText.textContent = selectedDirectory ? `已选文件夹：${selectedDirectory.name}` : "整个分享";
    scopeText.title = selectedDirectory
      ? (selectedDirectory.sharePath || selectedDirectory.name)
      : "转存分享内的全部文件和文件夹";
    scopeText.classList.toggle("picked", Boolean(selectedDirectory));
    browseButton.textContent = selectedDirectory ? "重新选择" : "选择文件夹";
  }
  function renderBrowser() {
    const frame = browserFrames[browserFrames.length - 1] || [];
    crumb.textContent = "";
    const rootButton = document.createElement("button");
    rootButton.type = "button";
    rootButton.textContent = "整个分享";
    rootButton.addEventListener("click", () => {
      if (browseLoading) return;
      browserTrail = [];
      browserFrames = browserFrames.slice(0, 1);
      renderBrowser();
    });
    crumb.appendChild(rootButton);
    browserTrail.forEach((dir, index) => {
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "/";
      crumb.appendChild(sep);
      if (index < browserTrail.length - 1) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = dir.name;
        button.addEventListener("click", () => {
          if (browseLoading) return;
          browserTrail = browserTrail.slice(0, index + 1);
          browserFrames = browserFrames.slice(0, index + 2);
          renderBrowser();
        });
        crumb.appendChild(button);
      } else {
        const current = document.createElement("span");
        current.textContent = dir.name;
        crumb.appendChild(current);
      }
    });
    listEl.textContent = "";
    if (!frame.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = browserTrail.length ? "（空文件夹）" : "（没有可转存的文件）";
      listEl.appendChild(empty);
    } else {
      for (const item of frame) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = `item${item.isDirectory ? "" : " file"}`;
        row.disabled = !item.isDirectory;
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = item.name;
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = item.isDirectory ? "文件夹" : "文件";
        row.append(name, tag);
        if (item.isDirectory) row.addEventListener("click", () => enterDirectory(item));
        listEl.appendChild(row);
      }
    }
    pickButton.textContent = browserTrail.length ? "转存此文件夹" : "转存整个分享";
  }
  async function enterDirectory(dir) {
    if (!browseTransfer || browseLoading) return;
    browseLoading = true;
    listEl.textContent = "";
    const loading = document.createElement("div");
    loading.className = "empty";
    loading.textContent = "正在读取目录…";
    listEl.appendChild(loading);
    const nextTrail = [...browserTrail, dir];
    const nextIndex = nextTrail.length;
    try {
      const items = await browseTransfer.listShareDirectory(dir.id);
      browseLoading = false;
      browserTrail = nextTrail;
      browserFrames = browserFrames.slice(0, nextIndex).concat([items]);
      renderBrowser();
    } catch (error) {
      browseLoading = false;
      console.error("[夸克网盘批量转存]", error);
      log(`❌ 读取目录失败：${error.message}`);
      if (browseTransfer) renderBrowser();
    }
  }

  launcher.addEventListener("click", () => { panel.hidden = !panel.hidden; });
  byId("qph-close").addEventListener("click", () => { panel.hidden = true; });
  for (const input of [urlInput, passwordInput, destinationInput]) input.addEventListener("change", save);
  for (const input of [urlInput, passwordInput]) {
    input.addEventListener("input", () => {
      if (browseTransfer && inputSig() !== browseSig) resetScope();
    });
  }
  browseButton.addEventListener("click", async () => {
    if (running || browseLoading) return;
    if (!urlInput.value.trim()) return urlInput.focus();
    const sig = inputSig();
    if (browseTransfer && browseSig === sig) {
      browser.hidden = false;
      renderBrowser();
      return;
    }
    save();
    browseLoading = true;
    browseButton.disabled = true;
    status.textContent = "";
    log("正在读取分享信息…");
    try {
      const transfer = new QuarkPanTransfer({ destination: destinationInput.value, onProgress: log });
      const loaded = await transfer.loadShare(urlInput.value.trim(), passwordInput.value.trim());
      browseTransfer = transfer;
      browseSig = sig;
      browserTrail = [];
      browserFrames = [transfer.items];
      log(`已读取分享「${loaded.title || "未命名分享"}」，发现 ${transfer.directories.length} 个文件夹、${transfer.files.length} 个文件`);
      browser.hidden = false;
      renderBrowser();
    } catch (error) {
      console.error("[夸克网盘批量转存]", error);
      log(`❌ ${error.message}`);
    } finally {
      browseLoading = false;
      browseButton.disabled = false;
    }
  });
  pickButton.addEventListener("click", () => {
    if (browserTrail.length) {
      const dir = browserTrail[browserTrail.length - 1];
      const path = browserTrail.map((item) => item.name);
      selectedDirectory = {
        ...dir,
        path,
        sharePath: `/${path.join("/")}`,
        stoken: browseTransfer ? browseTransfer.stoken : ""
      };
    } else {
      selectedDirectory = null;
    }
    browser.hidden = true;
    renderScope();
  });
  cancelButton.addEventListener("click", () => {
    browser.hidden = true;
    renderBrowser();
  });
  startButton.addEventListener("click", async () => {
    if (running) return;
    if (!urlInput.value.trim()) return urlInput.focus();
    save();
    browser.hidden = true;
    running = true;
    startButton.disabled = true;
    browseButton.disabled = true;
    startButton.textContent = "正在转存…";
    status.textContent = "";
    try {
      const sig = inputSig();
      if (browseTransfer && browseSig === sig) {
        browseTransfer.destination = normalizeDestination(destinationInput.value);
        browseTransfer.onProgress = log;
        await browseTransfer.transferScope(selectedDirectory);
      } else {
        const transfer = new QuarkPanTransfer({ destination: destinationInput.value, onProgress: log });
        await transfer.run(urlInput.value.trim(), passwordInput.value.trim(), { scope: selectedDirectory });
      }
      log("✅ 转存成功，请刷新夸克网盘文件列表");
      urlInput.value = "";
      passwordInput.value = "";
      resetScope();
      save();
    } catch (error) {
      console.error("[夸克网盘批量转存]", error);
      log(`❌ ${error.message}`);
    } finally {
      running = false;
      startButton.disabled = false;
      browseButton.disabled = false;
      startButton.textContent = "开始转存";
    }
  });
  renderScope();
})();
