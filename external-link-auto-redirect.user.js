// ==UserScript==
// @name         外链自动跳转
// @namespace    http://tampermonkey.net/
// @version      0.5.0
// @description  自动跳转链接，自动完成CSDN、掘金、简书、知乎、贴吧、码云、QQ、LeetCode、腾讯文档、金山文档、linux.do等网站的外链跳转/询问界面的跳转
// @author       myaijarvis
// @icon         https://greasyfork.org/packs/media/images/blacklogo16-5421a97c75656cecbe2befcec0778a96.png

// @match        *://link.csdn.net/*
// @match        *://link.juejin.cn/*
// @match        *://link.zhihu.com/*
// @match        *://www.jianshu.com/go-wild*
// @match        *://jump.bdimg.com/safecheck/index?url=*
// @match        *://gitee.com/link*
// @match        *://c.pc.qq.com/*.html?pfurl=*
// @match        *://leetcode-cn.com/link/?target=*
// @match        *://leetcode.cn/link/?target=*
// @match        *://hd.nowcoder.com/link.html?target=*
// @match        https://docs.qq.com/*
// @match        *://www.kdocs.cn/*
// @match        *://kdocs.cn/*
// @match        https://linux.do/*

// @run-at       document-start
// @grant        none
// @downloadURL https://update.greasyfork.org/scripts/438364/%E5%A4%96%E9%93%BE%E8%87%AA%E5%8A%A8%E8%B7%B3%E8%BD%AC.user.js
// @updateURL https://update.greasyfork.org/scripts/438364/%E5%A4%96%E9%93%BE%E8%87%AA%E5%8A%A8%E8%B7%B3%E8%BD%AC.meta.js
// ==/UserScript==

(function() {
    'use strict';
    /*
      原理：获取外链的链接地址，然后直接跳转，而不是点击按钮触发网站跳转（其他脚本常见做法）
      代码比较少，新手可以学习一下
    */

    function isHostIn(hostname, domains) {
        const host = hostname.toLowerCase();
        return domains.some(domain => host === domain || host.endsWith('.' + domain));
    }

    function safeDecode(value) {
        try {
            const decoded = decodeURIComponent(value);
            return /^https?:\/\//i.test(decoded) ? decoded : value;
        } catch (err) {
            return value;
        }
    }

    function showJumpToast(text) {
        const host = document.body || document.documentElement;
        if (!host) return;
        const toast = document.createElement('div');
        toast.textContent = text;
        toast.style.cssText = [
            'position:fixed',
            'top:40%',
            'left:50%',
            'transform:translate(-50%,-50%)',
            'padding:12px 20px',
            'border-radius:4px',
            'background:rgba(0,0,0,0.7)',
            'color:#fff',
            'font-size:16px',
            'line-height:1.5',
            'z-index:2147483647',
            'pointer-events:none'
        ].join(';');
        host.appendChild(toast);
    }

    // 以下为传统中转页逻辑：从当前地址或页面元素中取出目标地址后跳转
    function getPromptTarget() {
        const url = document.URL;

        // linux.do 若通过 /clicks/track?url=... 中转页打开外链
        if (isHostIn(location.hostname, ['linux.do']) && /^\/clicks\/track\/?$/.test(location.pathname)) {
            const raw = new URL(url).searchParams.get('url') || '';
            return /^https?:\/\//i.test(raw) ? raw : safeDecode(raw);
        }

        let target_url = '';

        if (url.match(/jump.bdimg.com/)) { // 贴吧  url路径上的跳转地址加密了，只能寻找其他方法
            const linkEl = document.querySelector("body > div.warning_wrap.clearfix > div.warning_info > p.link");
            target_url = linkEl ? linkEl.innerText : ''; // 贴吧jq无法获取值，用js
        } else if (url.match(/jianshu.com\/go-wild/)) {
            target_url = url.split("url=")[1] || '';
        } else if (url.match(/c\.pc\.qq\.com\/.*?\.html\?pfurl=/)) {
            target_url = url.split("pfurl=")[1] || '';
            target_url = target_url.split("&pfuin=")[0];
        } else {
            // 适用于通知路径在url上做参数的 比如https://link.csdn.net/?target=https%3A%2F%2Ftieba.baidu.com%2Fp%2F3303958322
            target_url = url.split("target=")[1] || '';
        }

        if (!target_url) return '';
        try {
            return decodeURIComponent(target_url);
        } catch (err) {
            return target_url;
        }
    }

    function jumpFromPromptPage() {
        const target_url = getPromptTarget();
        if (!target_url || !/^https?:\/\//i.test(target_url)) return;

        console.log(target_url);
        showJumpToast('正在跳转');
        // 0.5秒后跳转
        setTimeout(() => {
            window.location.href = target_url;
        }, 500);
    }

    // 腾讯文档 / 金山文档：点击表格、文档中的外链时，站点会先跳到中转确认页：
    //   腾讯文档 https://docs.qq.com/scenario/link.html?url=<encoded>
    //   金山文档 https://www.kdocs.cn/office/link?target=<encoded>
    // 在站点脚本运行前（document-start）接管 window.open 与链接点击，解包后直接打开目标页，不经过中转页。
    const LINK_WRAPPERS = [
        { hosts: ['docs.qq.com'], path: /^\/scenario\/link\.html$/, params: ['url'] },
        { hosts: ['kdocs.cn'], path: /^\/office\/link\/?$/, params: ['target', 'url'] }
    ];

    function findWrapperRule(hostname) {
        return LINK_WRAPPERS.find(rule => isHostIn(hostname, rule.hosts)) || null;
    }

    // 若 rawHref 为指定站点的中转页地址，返回其包裹的目标地址，否则返回空串
    function unwrapTargetUrl(rawHref) {
        if (!rawHref) return '';
        let parsed;
        try {
            parsed = new URL(rawHref, location.href);
        } catch (err) {
            return '';
        }
        const rule = findWrapperRule(parsed.hostname);
        if (!rule || !rule.path.test(parsed.pathname)) return '';
        for (const param of rule.params) {
            const raw = parsed.searchParams.get(param);
            if (!raw) continue;
            const target = safeDecode(raw);
            if (/^https?:\/\//i.test(target)) return target;
        }
        return '';
    }

    if (findWrapperRule(location.hostname)) {
        const nativeOpen = window.open;

        window.open = function(url) {
            const target = unwrapTargetUrl(url == null ? '' : String(url));
            if (target) return nativeOpen.call(window, target, '_blank', 'noopener,noreferrer');
            return nativeOpen.apply(window, arguments);
        };

        function openDirect(e) {
            let el = e.target;
            if (el && el.nodeType !== 1) el = el.parentElement;
            const a = el && el.closest ? el.closest('a[href]') : null;
            if (!a) return;
            const target = unwrapTargetUrl(a.getAttribute('href'));
            if (!target) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            nativeOpen.call(window, target, '_blank', 'noopener,noreferrer');
        }

        window.addEventListener('click', function(e) {
            if (e.button !== 0) return;
            openDirect(e);
        }, true);

        window.addEventListener('auxclick', function(e) {
            if (e.button !== 1) return;
            openDirect(e);
        }, true);

        // 兜底：若当前页就是中转页，立即替换为目标地址（不显示提示、不延时）
        const selfTarget = unwrapTargetUrl(location.href);
        if (selfTarget) {
            window.location.replace(selfTarget);
            return;
        }
        return;
    }

    // linux.do：外链点击时由站点弹出“打开外部链接”确认框，不会跳到中转页。
    // 在站点脚本注册监听之前（document-start）以捕获阶段接管点击，直接在新标签页打开目标地址。
    if (isHostIn(location.hostname, ['linux.do'])) {
        const INTERNAL_DOMAINS = ['linux.do', 'ldstatic.com'];

        // 兼容外链被包装成 /clicks/track?url=... 中转链接的情况
        function resolveExternalUrl(href) {
            let parsed;
            try {
                parsed = new URL(href, location.href);
            } catch (err) {
                return '';
            }

            let target = parsed.href;
            if (/\/clicks\/track\/?$/.test(parsed.pathname)) {
                const raw = parsed.searchParams.get('url');
                if (!raw) return '';
                target = safeDecode(raw);
            }

            let url;
            try {
                url = new URL(target);
            } catch (err) {
                return '';
            }
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
            if (isHostIn(url.hostname, INTERNAL_DOMAINS)) return '';
            return url.href;
        }

        function findExternalAnchor(e) {
            let el = e.target;
            if (el && el.nodeType !== 1) el = el.parentElement;
            const a = el && el.closest ? el.closest('a[href]') : null;
            if (!a) return null;
            // 图片灯箱、下载链接保持站点自身行为
            if (a.classList.contains('lightbox') || a.closest('.lightbox-wrapper') || a.hasAttribute('download')) return null;
            // 弹窗内的链接/按钮交给站点自己处理（例如确认框里的“继续”）
            if (a.closest('dialog, [role="dialog"], [role="alertdialog"], .d-modal, .modal-container, .modal')) return null;

            const target = resolveExternalUrl(a.getAttribute('href'));
            return target ? { anchor: a, target } : null;
        }

        // 阻止站点在 pointerdown/mousedown 等阶段提前弹出确认框（不调用 preventDefault，避免影响 click 触发）
        function blockSiteHandlerAtPress(e) {
            if (!findExternalAnchor(e)) return;
            e.stopPropagation();
            e.stopImmediatePropagation();
        }

        function openExternal(hit, e) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            window.open(hit.target, '_blank', 'noopener,noreferrer');
        }

        ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach(type => {
            window.addEventListener(type, blockSiteHandlerAtPress, true);
        });

        window.addEventListener('click', function(e) {
            if (e.button !== 0) return;
            const hit = findExternalAnchor(e);
            if (!hit) return;
            openExternal(hit, e);
        }, true);

        window.addEventListener('auxclick', function(e) {
            if (e.button !== 1) return;
            const hit = findExternalAnchor(e);
            if (!hit) return;
            openExternal(hit, e);
        }, true);

        // 兜底：若站点仍弹出了“打开外部链接”确认框，自动点击其中的“继续”按钮
        function isInExternalLinkDialog(el) {
            let node = el.parentElement;
            for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
                if (node === document.body || node === document.documentElement) break;
                const text = node.textContent || '';
                if (/打开外部链接|指向本站以外的网站|您将前往以下网站|非本站链接/.test(text)) return true;
            }
            return false;
        }

        function findContinueButton() {
            let candidates = [];

            if (document.evaluate) {
                try {
                    const xpath = "//*[(self::button or self::a or @role='button' or self::input) and " +
                        "((starts-with(normalize-space(.),'继续') and string-length(normalize-space(.))<=12) or " +
                        "(starts-with(normalize-space(@value),'继续') and string-length(normalize-space(@value))<=12))]";
                    const snapshot = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
                    for (let i = 0; i < snapshot.snapshotLength; i++) {
                        candidates.push(snapshot.snapshotItem(i));
                    }
                } catch (err) {
                    candidates = [];
                }
            }

            if (!candidates.length) {
                candidates = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"], .btn'));
            }

            for (const btn of candidates) {
                const text = (btn.innerText || btn.value || btn.textContent || '').replace(/\s+/g, '');
                if (!/^(继续|仍然继续)/.test(text) || text.length > 12) continue;
                if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
                if (btn.getClientRects && btn.getClientRects().length === 0) continue;
                if (isInExternalLinkDialog(btn)) return btn;
            }
            return null;
        }

        let modalCheckTimer = null;
        function scheduleModalCheck() {
            if (modalCheckTimer !== null) return;
            modalCheckTimer = setTimeout(function() {
                modalCheckTimer = null;
                const btn = findContinueButton();
                if (btn) btn.click();
            }, 50);
        }

        function startModalWatcher() {
            new MutationObserver(scheduleModalCheck).observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'style', 'open', 'hidden']
            });
        }

        if (document.documentElement) {
            startModalWatcher();
        } else {
            document.addEventListener('DOMContentLoaded', startModalWatcher, { once: true });
        }

        // 若站点仍通过 /clicks/track?url=... 中转页打开外链，则自动跳到目标地址
        if (/^\/clicks\/track\/?$/.test(location.pathname)) {
            jumpFromPromptPage();
        }
        return;
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', jumpFromPromptPage, { once: true });
    } else {
        jumpFromPromptPage();
    }
})();
