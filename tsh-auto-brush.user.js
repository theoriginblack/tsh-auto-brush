// ==UserScript==
// @name         TSH自动刷课
// @version      2.4.0-fix
// @namespace    wasd258-jpg.tsh-autobrush
// @description  清华社英语在线自动刷课（双引擎版）。自动识别站点版本：新版 /course_center/ 与旧站 /legacy/ 均支持，装一次即可。功能：自动答题+章节推进+查成绩+学习时长保活+媒体后台播放/多开/倍速。新版支持单选/多选/判断/填空/下拉/拖拽；语音题需真人录音。含结构自检。
// @author       WASD258-jpg
// @match        *://www.tsinghuaelt.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @license      GPL-3.0-only
// @icon         https://www.tsinghuaelt.com/favicon.ico
// @homepageURL  https://github.com/theoriginblack/tsh-auto-brush
// @supportURL   https://github.com/theoriginblack/tsh-auto-brush/issues
// @updateURL    https://github.com/theoriginblack/tsh-auto-brush/raw/main/tsh-auto-brush.user.js
// @downloadURL  https://github.com/theoriginblack/tsh-auto-brush/raw/main/tsh-auto-brush.user.js
// ==/UserScript==

/*
 * v2.4.0-fix —— 双引擎版（构建产物）
 *
 * ⚠ 本文件由 test/build-dual.js 从 engines/ 目录组装生成，请勿直接编辑。
 *   修改逻辑请改：
 *     engines/new-engine.user.js    （新版引擎）
 *     engines/legacy-engine.user.js （旧站引擎）
 *   然后运行 node test/build-dual.js 重新构建。
 *
 * 背景：站点自 2026-09 起双轨运行。
 *   /legacy/       → Angular 7 旧站（未下线）
 *   /course_center/ → Vue3 新版「智慧版」
 * 登录由统一认证中心按账号属性分流（type=3 的账号被送往旧站），
 * 因此不同用户可能落在不同前端上。本版把两套引擎都内置，按路径只启动一套，
 * 用户无需再判断该装哪个版本。
 *
 * 已知边界：
 *   - 新版引擎未在登录态由作者实测（作者账号被分流至旧站，无新版权限）
 *   - 语音题（口语/跟读/角色扮演）走驰声实时评测，需真人录音，脚本会提示跳过
 *   - 作业/考试模块的反作弊机制脚本不触碰
 */

// ============================================================================
// 引擎 A · 新版站点（/course_center/）—— 包裹在独立作用域内
// ============================================================================
function __TSH_NEW_ENGINE__() {

    'use strict';

    const SCRIPT_VERSION = '2.4.0-fix'; // 与 @version 保持一致

    // ============================================================================
    // 1. 新站契约常量（逆向自线上产物，构建版本 20260930165203）
    // ============================================================================

    const API_BASE = 'https://zhjyapi.tsinghuaelt.com/elt-user';
    const TOKEN_KEY = 'eltUserToken';          // localStorage 令牌键
    const TOKEN_HEADER = 'elt-user-token';     // 对应请求头名
    const REFRESH_KEY = 'eltsUserRefreshToken';
    const REFRESH_HEADER = 'elt-user-refresh-token';

    // contentType：1=教材(Textbook) 2=学生课程(StudentCourse)
    const CT = { TEXTBOOK: 1, STUDENT_COURSE: 2 };

    // 题型枚举（站点变量 Q 的字符串值）
    const TYPE = {
        SINGLE: 'choice_single',
        MULTIPLE: 'choice_multiple',
        FILL: 'fill_base',
        FILL_DIALOG: 'fill_dialog',
        FILL_IMAGE: 'fill_image',
        FILL_CLOZE: 'fill_word_selection',
        FILL_CLOZE_MN: 'fill_mchoosen',
        JUDGE: 'judge_basic',
        JUDGE_HIGH: 'judge_advanced',
        WRITING: 'essay_writing',
        TRANSLATE: 'essay_translate',
        QA: 'essay_questions_answers',
        CORRECT: 'correction_error',
        DRAG_ONE: 'matching_onetoonedrag',
        DRAG_MANY: 'matching_onetomanydrag',
        DRAG_FILL: 'matching_dragfillblank',
        DROP_IMG: 'matching_imagedropdown',
        DROP_PARA: 'matching_paragraphdropdown',
        COMBINED: 'combined_basic',
        READING: 'combined_read_comprehension',
        ORAL_SPEAK: 'oral_simple_speak',
        ORAL_FOLLOW: 'oral_follow_along',      // 注意：CSS 类名 listen-repeat-view 对应的就是它
        ORAL_ROLEPLAY: 'oral_roleplay',
        ORAL_WORDS: 'oral_vocabulary_learning'
    };

    // 走「裸标量」编码的题型（parseAnswer / parseDoRecord 只对这两个走该分支）。
    // 陷阱：judge_advanced 不在此列 —— 它的 doRecord 是 JSON 数组。
    const BARE_SCALAR_TYPES = new Set([TYPE.SINGLE, TYPE.JUDGE]);

    // 语音评测类题型（驰声 chivox 实时评测，必须真人录音）
    const SPEECH_TYPE_LIST = [TYPE.ORAL_SPEAK, TYPE.ORAL_FOLLOW, TYPE.ORAL_ROLEPLAY, TYPE.ORAL_WORDS];

    // 课程学习模式（站点变量 Hq）。它决定**成绩如何取值**，因而决定作答策略：
    //   自由模式   learnMode=1 → 学习成绩记录**末次**答题结果（反复提交会覆盖）
    //   闯关模式   learnMode=2 → 学习成绩记录**最高**答题结果（反复提交取最好）
    // 教师端配置界面原文（course-manage-main）：
    //   自由：「学生答对即时显示答案与解析，答错 N 次后显示答案与解析，学习成绩记录末次答题结果。」
    //   闯关：「学生任务过关后显示答案与解析，学习成绩记录最高答题结果。」
    const LEARN_MODE = { FREE: 1, BREAKTHROUGH: 2 };

    // ============================================================================
    // 2. 工具函数
    // ============================================================================

    const $ = (s, p) => Array.from((p || document).querySelectorAll(s));
    const $1 = (s, p) => (p || document).querySelector(s);
    // 任务生命周期与取消机制（单调递增 runId + AbortController + 可取消 sleep）
    // 每次启动/单轮运行生成唯一 runId；停止或重新启动时立即令旧 runId 失效并中断挂起的等待与请求，
    // 防止旧任务恢复执行后继续操作 DOM、提交答案或与新任务并发。
    let _runSeq = 0;
    let _activeRunId = 0;
    let _activeAbort = null;
    const _activeSleepTimers = new Set();

    function makeCancelError() {
        const err = new Error('TASK_CANCELLED');
        err.code = 'TASK_CANCELLED';
        err.name = 'AbortError';
        return err;
    }
    function isCancelError(e) { return !!(e && e.code === 'TASK_CANCELLED'); }
    function isRunCancelled(runId) { return !!runId && runId !== _activeRunId; }
    function throwIfCancelled(runId) { if (isRunCancelled(runId)) throw makeCancelError(); }
    function getRunSignal(runId) {
        return (runId && runId === _activeRunId && _activeAbort) ? _activeAbort.signal : null;
    }
    function cancelActiveRun() {
        _activeRunId = 0;
        if (_activeAbort) {
            try { _activeAbort.abort(); } catch (e) {}
            _activeAbort = null;
        }
        Array.from(_activeSleepTimers).forEach(entry => {
            clearTimeout(entry.id);
            entry.wake();
        });
        _activeSleepTimers.clear();
    }
    function beginRun() {
        cancelActiveRun();
        _activeRunId = ++_runSeq;
        _activeAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
        return { id: _activeRunId, signal: _activeAbort ? _activeAbort.signal : null };
    }

    function sleep(ms, runId) {
        if (isRunCancelled(runId)) return Promise.reject(makeCancelError());
        return new Promise((resolve, reject) => {
            const entry = {
                id: null,
                wake: () => {
                    _activeSleepTimers.delete(entry);
                    if (isRunCancelled(runId)) reject(makeCancelError());
                    else resolve();
                }
            };
            entry.id = setTimeout(entry.wake, ms);
            if (runId) _activeSleepTimers.add(entry);
        });
    }
    const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
    const log = (...a) => { try { console.log('[刷课]', ...a); } catch (e) {} };

    // 兼容安全整数与 16+ 位雪花 ID：安全整数转 Number（兼容既有接口/测试契约），超界保留 String 防精度丢失
    function toSafeId(v) {
        if (v === undefined || v === null || v === '') return null;
        const s = String(v).trim();
        if (!/^\d+$/.test(s)) return s;
        const n = Number(s);
        return Number.isSafeInteger(n) ? n : s;
    }

    // 隔离存储（优先 GM_getValue/GM_setValue，避免密钥暴露在页面 localStorage）
    function secretGet(key) {
        try {
            if (typeof GM_getValue === 'function') {
                const v = GM_getValue(key, null);
                if (v !== null && v !== undefined && v !== '') return String(v);
                try {
                    const legacy = localStorage.getItem(key);
                    if (legacy) {
                        if (typeof GM_setValue === 'function') GM_setValue(key, legacy);
                        localStorage.removeItem(key);
                        return legacy;
                    }
                } catch (e) {}
                return null;
            }
            return localStorage.getItem(key);
        } catch (e) { return null; }
    }
    function secretSet(key, val) {
        try {
            const s = String(val);
            if (typeof GM_setValue === 'function') {
                GM_setValue(key, s);
                try { localStorage.removeItem(key); } catch (e) {}
                return;
            }
            localStorage.setItem(key, s);
        } catch (e) {}
    }

    // 跨域 POST（优先 GM_xmlhttpRequest 绕过 CORS，测试/无权限环境回退 fetch；支持 runId 取消）
    async function httpPost(url, headers, body, timeoutMs, runId) {
        throwIfCancelled(runId);
        const runSig = getRunSignal(runId);
        if (typeof GM_xmlhttpRequest === 'function') {
            return new Promise((resolve, reject) => {
                let req = null;
                const onAbort = () => {
                    try { if (req && typeof req.abort === 'function') req.abort(); } catch (e) {}
                    reject(makeCancelError());
                };
                const cleanup = () => {
                    if (runSig && typeof runSig.removeEventListener === 'function') {
                        runSig.removeEventListener('abort', onAbort);
                    }
                };
                if (runSig) {
                    if (runSig.aborted) { reject(makeCancelError()); return; }
                    if (typeof runSig.addEventListener === 'function') runSig.addEventListener('abort', onAbort, { once: true });
                }
                req = GM_xmlhttpRequest({
                    method: 'POST',
                    url,
                    headers,
                    data: body,
                    timeout: timeoutMs || 30000,
                    onload: (r) => {
                        cleanup();
                        if (isRunCancelled(runId)) { reject(makeCancelError()); return; }
                        resolve({
                            ok: r.status >= 200 && r.status < 300,
                            status: r.status,
                            text: async () => String(r.responseText || ''),
                            json: async () => JSON.parse(r.responseText || '{}')
                        });
                    },
                    onerror: () => { cleanup(); reject(isRunCancelled(runId) ? makeCancelError() : new Error('网络错误')); },
                    ontimeout: () => { cleanup(); const err = new Error('请求超时'); err.name = 'AbortError'; reject(err); }
                });
            });
        }
        const ctrl = new AbortController();
        const onAbort = () => ctrl.abort();
        if (runSig && typeof runSig.addEventListener === 'function') runSig.addEventListener('abort', onAbort, { once: true });
        const t = setTimeout(() => ctrl.abort(), timeoutMs || 30000);
        try {
            const resp = await fetch(url, { method: 'POST', headers, body, signal: ctrl.signal });
            throwIfCancelled(runId);
            return resp;
        } catch (e) {
            if (isRunCancelled(runId)) throw makeCancelError();
            throw e;
        } finally {
            clearTimeout(t);
            if (runSig && typeof runSig.removeEventListener === 'function') runSig.removeEventListener('abort', onAbort);
        }
    }

    // 派发完整鼠标序列（antd 组件监听 pointer/mouse 组合，顺序须与真实浏览器一致）
    function clickSeq(el) {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const base = { bubbles: true, cancelable: true, clientX: x, clientY: y };
        el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }, base)));
        el.dispatchEvent(new MouseEvent('mousedown', Object.assign({ button: 0, buttons: 1 }, base)));
        el.dispatchEvent(new PointerEvent('pointerup', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }, base)));
        el.dispatchEvent(new MouseEvent('mouseup', Object.assign({ button: 0, buttons: 0 }, base)));
        el.dispatchEvent(new MouseEvent('click', Object.assign({ button: 0, buttons: 0 }, base)));
        return true;
    }
    // 写入文本（适配 React/Vue 受控组件：先置原生值再派发 input/change）
    function fillInput(el, val) {
        if (!el) return false;
        const isTA = el.tagName === 'TEXTAREA';
        const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
        const ctor = isTA
            ? (win.HTMLTextAreaElement || (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement : null))
            : (win.HTMLInputElement || (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement : null));
        const setter = ctor && ctor.prototype ? Object.getOwnPropertyDescriptor(ctor.prototype, 'value') : null;
        if (setter && setter.set) setter.set.call(el, val); else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }
    // 派发焦点类事件。FocusEvent 在部分环境（如离线测试的 mock DOM）不存在，
    // 退回普通 Event —— 站点只读事件类型与 relatedTarget（undefined/null 均可）。
    function fireFocusEvent(el, type) {
        if (!el) return false;
        let ev;
        try { ev = new FocusEvent(type, { bubbles: true, relatedTarget: null }); }
        catch (e) { ev = new Event(type, { bubbles: true }); }
        try { el.dispatchEvent(ev); } catch (e) {}
        return true;
    }

    // 写入 contenteditable（新站填空题主体是 span.zty-exercise-item-fill-blank-do）
    //
    // 【实测】只做 textContent + input + blur 是**不够**的：DOM 会有值，但站点的
    // doRecord 不更新，点提交时被前端硬门禁拦下（提示「已完成 0 题」）。
    //
    // 站点填空题组件（产物 src-DZ23PK2 的 Ij()）在容器 #do_{id} 上绑定：
    //   input    → O()  用 span.id 作 key 写入 doRecord，并置 changed = true
    //   focusout → M()  置 focus = false，若 inner 也为 false 则 emit doRecordChange
    //   mouseout → j()  置 inner = false，若 focus 也为 false 则 emit doRecordChange
    // 即必须让 changed / focus / inner 三个标志依次就位，才会真正提交作答。
    // 注意监听的是 focusout（冒泡）而非 blur。
    function fillEditable(el, val) {
        if (!el) return false;
        try { el.focus(); } catch (e) {}
        fireFocusEvent(el, 'focusin');
        el.textContent = val;
        el.dispatchEvent(new InputEvent('input', {
            bubbles: true, cancelable: true, inputType: 'insertText', data: val
        }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        fireFocusEvent(el, 'focusout');
        try { el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); } catch (e) {
            el.dispatchEvent(new Event('mouseout', { bubbles: true }));
        }
        return true;
    }

    // ============================================================================
    // 3. API 层（新站契约）
    // ============================================================================

    function getToken() {
        try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
    }
    function getRefreshToken() {
        try { return localStorage.getItem(REFRESH_KEY) || ''; } catch (e) { return ''; }
    }

    // 统一请求：自动带 elt-user-token，解析 {code,data,message}
    //
    // 【已证实的限流契约】站点全局拦截器对 429 只做提示 + reject，**无重试、无退避**：
    //   if (status===429 || data.code===429) { error('提交过于频繁，请休息一下，1分钟后再试'); reject() }
    // 因此脚本必须自己实现冷却，否则连击只会持续吃 429。
    const RATE_LIMIT_COOLDOWN_MS = 60000;   // 与站点提示文案一致：1 分钟
    let rateLimitedUntil = 0;

    function isRateLimited() { return Date.now() < rateLimitedUntil; }
    function rateLimitRemainSec() { return Math.max(0, Math.ceil((rateLimitedUntil - Date.now()) / 1000)); }
    function enterRateLimit() { rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS; }

    async function api(path, opts) {
        opts = opts || {};
        throwIfCancelled(opts.runId);
        // 冷却期内不发请求（读接口豁免，避免正常浏览被阻断）
        if (isRateLimited() && opts.method && opts.method !== 'GET') {
            return { code: 429, message: '本地冷却中（剩余 ' + rateLimitRemainSec() + 's）', data: null, _localCooldown: true };
        }
        const url = API_BASE + path;
        const qs = opts.params
            ? '?' + Object.entries(opts.params)
                .filter(([, v]) => v !== undefined && v !== null && v !== '')
                .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
                .join('&')
            : '';
        const headers = { 'Content-Type': 'application/json;charset=UTF-8', 'Accept-Language': 'zh-CN' };
        const tok = getToken();
        if (tok) headers[TOKEN_HEADER] = tok;

        const init = { method: opts.method || 'GET', headers, credentials: 'omit' };
        if (opts.data !== undefined) init.body = JSON.stringify(opts.data);
        const runSig = getRunSignal(opts.runId);
        if (runSig) init.signal = runSig;

        let resp;
        const fullUrl = url + qs;
        _trackOwnUrl(fullUrl);
        try {
            resp = await fetch(fullUrl, init);
        } catch (e) {
            _untrackOwnUrl(fullUrl);
            if (isRunCancelled(opts.runId)) throw makeCancelError();
            return { code: -1, message: '网络错误：' + e.message, data: null };
        }
        throwIfCancelled(opts.runId);
        // 限流（即使非 JSON 响应也进入冷却）
        if (resp.status === 429) {
            enterRateLimit();
            return { code: 429, message: '触发限流，已冷却 ' + (RATE_LIMIT_COOLDOWN_MS / 1000) + 's', data: null, _rateLimited: true };
        }
        let body = null;
        let isJson = true;
        try { body = await resp.json(); } catch (e) { isJson = false; }

        if (body && body.code === 429) {
            enterRateLimit();
            return { code: 429, message: '触发限流，已冷却 ' + (RATE_LIMIT_COOLDOWN_MS / 1000) + 's', data: null, _rateLimited: true };
        }

        // 令牌过期：支持非 JSON 401 响应，尝试刷新一次后重试
        if ((resp.status === 401 || (body && body.code === 401)) && !opts._retried) {
            const ok = await refreshToken();
            if (ok) { opts._retried = true; return api(path, opts); }
        }
        if (!isJson) return { code: resp.status, message: '响应非 JSON（HTTP ' + resp.status + '）', data: null };
        return body;
    }

    let _refreshPromise = null;
    async function refreshToken() {
        if (_refreshPromise) return _refreshPromise;
        _refreshPromise = (async () => {
            const t = getToken(), rt = getRefreshToken();
            if (!t || !rt) return false;
            try {
                const resp = await fetch(API_BASE + '/user/refresh/token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json;charset=UTF-8', [TOKEN_HEADER]: t, [REFRESH_HEADER]: rt },
                    credentials: 'omit',
                    body: '{}'
                });
                if (resp.status === 429) { enterRateLimit(); return false; }
                if (!resp.ok) return false;
                const b = await resp.json();
                if (b && b.code === 200 && b.data && b.data.token) {
                    localStorage.setItem(TOKEN_KEY, b.data.token);
                    if (b.data.refreshToken) localStorage.setItem(REFRESH_KEY, b.data.refreshToken);
                    return true;
                }
            } catch (e) {}
            return false;
        })();
        try { return await _refreshPromise; } finally { _refreshPromise = null; }
    }

    // --- 内容与题目 ---
    const apiGetContent = (bizId, catalogId, contentType, runId) =>
        api('/textbook/course/' + bizId + '/content/' + catalogId + '/list', { params: { content_type: contentType }, runId });

    const apiGetExercise = (contentId, contentType, bizId, userId, runId) =>
        api('/question/echo/content/' + contentId + '/answer', {
            params: { content_type: contentType, biz_id: bizId, user_id: userId || undefined },
            runId
        });

    const apiSubmitAnswer = (payload, runId) => api('/question/submit/answer', { method: 'POST', data: payload, runId });

    const apiMarkContentDone = (courseId, catalogId, contentId, runId) =>
        api('/user/study/course/content/record', { method: 'POST', data: { courseId, catalogId, contentId }, runId });

    // 课程详情：携带**判分规则**（learnMode / freeShowAnswer / passShowAnswer /
    // errorNumShow / caculateToGrade / learnTimeLimit）。
    // 阅读器页面自身也调这个接口；实测其返回里这些字段齐全。
    const apiGetCourseDetail = (courseId) => api('/course/' + courseId + '/detail');

    // ============================================================================
    // 4. 路由与页面识别
    // ============================================================================

    // 站点 SPA 点侧边栏/翻页时不改 URL，通过 PerformanceObserver + Resource Timing 捕获页面自己发出的最新取题请求
    let _observedContentId = null;
    let _perfScannedIdx = 0;
    let _submitPerfTotal = 0;
    let _lastSubmitPerfEntry = null;
    let _resourceObserverStarted = false;
    const _seenPerfEntries = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    const _ownApiUrls = new Map();

    function _pruneOwnUrls(now) {
        if (_ownApiUrls.size <= 50) return;
        for (const [k, list] of _ownApiUrls.entries()) {
            const kept = list.filter(ts => now - ts < 60000);
            if (kept.length) _ownApiUrls.set(k, kept);
            else _ownApiUrls.delete(k);
        }
    }
    function _trackOwnUrl(fullUrl) {
        if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return;
        const now = Date.now();
        _pruneOwnUrls(now);
        const list = _ownApiUrls.get(fullUrl) || [];
        list.push(now);
        _ownApiUrls.set(fullUrl, list);
    }
    function _consumeOwnUrl(fullUrl) {
        const list = _ownApiUrls.get(fullUrl);
        if (!list || !list.length) return false;
        list.shift();
        if (!list.length) _ownApiUrls.delete(fullUrl);
        return true;
    }
    function _untrackOwnUrl(fullUrl) {
        const list = _ownApiUrls.get(fullUrl);
        if (!list || !list.length) return;
        list.pop();
        if (!list.length) _ownApiUrls.delete(fullUrl);
    }
    function routeKeyOf(r) {
        if (!r || !r.bizId || !r.contentId) return '';
        return String(r.bizId) + '|' + String(r.contentType || '') + '|' + String(r.contentId);
    }

    function clearExerciseCache(reason, detail) {
        if (currentResp || currentRespKey) {
            log(reason || '已清空过期题目缓存', detail || { prev: currentRespKey });
        }
        currentResp = null;
        currentRespKey = '';
        currentRespRoute = null;
        lastAnswerMap = new Map();
    }

    function isRouteStill(expectedRoute) {
        const nowKey = routeKeyOf(parseReaderRoute());
        const expKey = routeKeyOf(expectedRoute);
        if (!nowKey) return false;
        if (expKey && nowKey !== expKey) return false;
        if (currentRespKey && nowKey !== currentRespKey) return false;
        return true;
    }

    function assertRouteMatches(expectedRoute, label) {
        if (isRouteStill(expectedRoute)) return true;
        const msg = '检测到页面章节已切换，已中止' + (label || '操作') + '以防数据错配';
        log(msg, { expected: routeKeyOf(expectedRoute), cached: currentRespKey, current: routeKeyOf(parseReaderRoute()) });
        status(msg);
        return false;
    }

    function _ingestResourceEntry(entry) {
        if (!entry || typeof entry !== 'object') return;
        if (_seenPerfEntries) {
            if (_seenPerfEntries.has(entry)) return;
            _seenPerfEntries.add(entry);
        }
        const name = entry.name ? String(entry.name) : '';
        if (!name) return;
        if (/\/question\/submit\/answer/.test(name)) {
            _submitPerfTotal++;
            _lastSubmitPerfEntry = {
                name: name,
                responseStatus: typeof entry.responseStatus === 'number' ? entry.responseStatus : undefined
            };
        }
        if (!name.startsWith(API_BASE)) return;
        if (_consumeOwnUrl(name)) return;
        const mc = name.match(/\/question\/echo\/content\/(\d+)\/answer/);
        if (mc) {
            const nextId = toSafeId(mc[1]);
            if (nextId !== null && String(nextId) !== String(_observedContentId)) {
                const prevId = _observedContentId !== null ? _observedContentId : (currentRespRoute && currentRespRoute.contentId);
                _observedContentId = nextId;
                if (prevId !== null && prevId !== undefined && String(prevId) !== String(nextId)) {
                    clearExerciseCache('检测到 SPA 切换章节，已废弃旧题目缓存', { from: prevId, to: nextId });
                }
            }
        }
    }

    function syncObservedRoute() {
        try {
            if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return;
            const entries = performance.getEntriesByType('resource') || [];
            if (entries.length < _perfScannedIdx) _perfScannedIdx = 0;
            for (let i = _perfScannedIdx; i < entries.length; i++) {
                _ingestResourceEntry(entries[i]);
            }
            _perfScannedIdx = entries.length;
            // 避免命中浏览器默认 250 条 Resource Timing 缓冲上限导致长会话静默失明
            if (entries.length >= 200 && typeof performance.clearResourceTimings === 'function') {
                performance.clearResourceTimings();
                _perfScannedIdx = 0;
            }
        } catch (e) {}
    }

    function initResourceObserver() {
        if (_resourceObserverStarted) return;
        _resourceObserverStarted = true;
        try {
            if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
                performance.setResourceTimingBufferSize(1000);
            }
        } catch (e) {}
        try {
            if (typeof performance !== 'undefined' && typeof performance.addEventListener === 'function') {
                performance.addEventListener('resourcetimingbufferfull', function () {
                    syncObservedRoute();
                    try {
                        if (typeof performance.clearResourceTimings === 'function') {
                            performance.clearResourceTimings();
                            _perfScannedIdx = 0;
                        }
                    } catch (e) {}
                });
            }
        } catch (e) {}
        try {
            if (typeof PerformanceObserver === 'function') {
                const obs = new PerformanceObserver(function (list) {
                    try {
                        (list.getEntries() || []).forEach(_ingestResourceEntry);
                    } catch (e) {}
                });
                try { obs.observe({ type: 'resource', buffered: true }); }
                catch (e) { obs.observe({ entryTypes: ['resource'] }); }
            }
        } catch (e) {}
    }

    // 阅读器路由：/course_center/reader/{Textbook|StudentCourse|PublicCourse}/{bizId}?catalogId=&contentId=
    function parseReaderRoute() {
        const m = location.pathname.match(/\/course_center\/reader\/([^/]+)\/(\d+)/i);
        if (!m) return null;
        syncObservedRoute();
        const q = new URLSearchParams(location.search);
        const rawType = m[1];
        let contentType = CT.TEXTBOOK;
        // 【登录态实测修正】路由段实际是带下划线的 student_course / public_course。
        // 原正则 /studentcourse/ 因下划线永远不匹配，导致 contentType 恒为 1，
        // 取题接口随之返回 80020「内容项不存在！」。
        // 实测：content_type=2 时 student_course 取题返回 200。
        if (/student_?course/i.test(rawType)) contentType = CT.STUDENT_COURSE;
        else if (/public_?course/i.test(rawType)) contentType = CT.STUDENT_COURSE; // 公共课与课程同走 content_type=2
        const urlCat = toSafeId(q.get('catalogId'));
        const urlContent = toSafeId(q.get('contentId'));
        const switchedInSpa = _observedContentId !== null && String(_observedContentId) !== String(urlContent);
        return {
            type: rawType,
            contentType: contentType,
            bizId: m[2],
            // 若检测到 SPA 内部已切到新 contentId（URL 未更新），不沿用过期的 URL catalogId
            catalogId: switchedInSpa ? null : urlCat,
            contentId: _observedContentId !== null ? _observedContentId : urlContent
        };
    }

    // 页面识别（新站 DOM）
    const SEL = {
        readerRoot: '.textbook-preview-content',
        chapterSection: '.chapter-section',
        contentItem: '.content-item',
        exercisePreview: '.unit-exercise-preview',
        exerciseList: '.exercise-list',
        exerciseItem: '.exercise-item',
        exerciseContent: '.exercise-content',
        exerciseView: '.exercise-view',
        paginationBtn: '.pagination-btn',
        // 【登录态实测修正】站点并不存在 .pagination-btn-wrap。
        // 实测结构：div.preview-pagination 下同时挂着 2 个 button.pagination-btn
        // 与 1 个 .pagination-text（计数 "25/377"），即计数 span 与按钮是**同容器兄弟**，
        // 而非原先推断的「计数 span 包着 wrap」。
        paginationWrap: '.preview-pagination',
        // 答题计数：产物中 exercise-actions 内渲染的两个容器为
        //   hae = { class: 'unit-exercise-answer-account' }（作答情况/次数）
        //   gae = { class: 'right-button' }（右侧按钮区）
        // 旧命名 answer-count 在产物中仅 1 处且非独立类，保留作兼容探测。
        // 另注：分页栏位于 .preview-navbar 内，仅在「预览模式 + 总页数>0」时渲染。
        answerCount: '.answer-count',
        answerAccount: '.unit-exercise-answer-account',
        exerciseActions: '.exercise-actions',
        previewNavbar: '.preview-navbar'
    };

    function isReaderPage() {
        return !!parseReaderRoute() && !!$1(SEL.readerRoot);
    }
    function isCoursePage() {
        // 兼容：未进入具体阅读器但在课程中心
        return /\/course_center\//.test(location.pathname);
    }

    // ============================================================================
    // 4bis. 课程判分策略 —— 作答前必须先分清模式
    // ============================================================================
    //
    // 【为什么必须先分清】
    // 学习模式决定「反复提交」的后果，因而决定脚本敢不敢试错：
    //   自由模式 → 成绩记**末次**：中途提交的错答案会成为最终成绩，除非最后一次答对
    //   闯关模式 → 成绩记**最高**：反复提交不会拉低成绩
    // 另有 errorNumShow 决定要答错几次服务端才下发标准答案。
    //
    // 【证据】教师端配置界面（course-manage-main）对两种模式的原文说明见 LEARN_MODE 注释；
    // 字段本身来自 GET /course/{id}/detail，阅读器页面自身也调这个接口。
    //
    // 【保守原则】读不到策略时一律视为「不可试错」，宁可不做也不冒险改成绩。

    let coursePolicy = null;

    // 拉取并缓存当前课程的判分策略
    async function loadCoursePolicy(force, runId) {
        throwIfCancelled(runId);
        const r = parseReaderRoute();
        if (!r) return null;
        const key = r.bizId + '|' + r.contentType;
        if (!force && coursePolicy && coursePolicy.key === key) return coursePolicy;
        if (r.contentType === CT.TEXTBOOK) {
            coursePolicy = { key: key, loaded: false, error: '教材模式无课程判分策略' };
            return coursePolicy;
        }

        const resp = await apiGetCourseDetail(r.bizId);
        throwIfCancelled(runId);
        if (!resp || resp.code !== 200 || !resp.data) {
            coursePolicy = { key: key, loaded: false, error: (resp && resp.message) || '未知错误' };
            return coursePolicy;
        }
        const d = resp.data;
        coursePolicy = {
            key: key,
            loaded: true,
            learnMode: Number(d.learnMode),
            freeShowAnswer: Number(d.freeShowAnswer),
            passShowAnswer: Number(d.passShowAnswer),
            errorNumShow: Number(d.errorNumShow),
            caculateToGrade: Number(d.caculateToGrade),
            learnTimeLimit: Number(d.learnTimeLimit)
        };
        log('课程判分策略', coursePolicy);
        return coursePolicy;
    }

    // 由策略推导出「该模式下反复提交是否安全」
    function strategyOf(p) {
        if (!p || !p.loaded) {
            return {
                mode: '未知', retrySafe: false, gradeBy: '-',
                note: '未能读到课程设置，出于安全考虑不做试错提交'
            };
        }
        if (p.learnMode === LEARN_MODE.BREAKTHROUGH) {
            return {
                mode: '闯关模式', retrySafe: true, gradeBy: '最高',
                note: '成绩记录最高答题结果 —— 反复提交不会拉低成绩；任务达标后显示答案与解析'
            };
        }
        if (p.learnMode === LEARN_MODE.FREE) {
            return {
                mode: '自由模式', retrySafe: false, gradeBy: '末次',
                note: '成绩记录末次答题结果 —— 中途的错误提交会成为最终成绩，除非最后一次答对'
            };
        }
        return {
            mode: '未知(' + p.learnMode + ')', retrySafe: false, gradeBy: '-',
            note: '未识别的学习模式，不做试错提交'
        };
    }

    // 服务端在答错几次后下发标准答案。
    // 读不到课程设置、或 errorNumShow 非正数时返回 **Infinity**，表示「永不试错」
    // （调用方用 Number.isFinite 判定，Infinity 即跳过试错）。
    function answerRevealThreshold(p) {
        if (!p || !p.loaded) return Infinity;          // 读不到 → 永不试错
        const n = Number(p.errorNumShow);
        return Number.isFinite(n) && n > 0 ? n : Infinity;
    }
    // 取顶层题卡。
    // 【关键】组合题（combined_basic / combined_read_comprehension）的子题同样带
    // `.exercise-item` 类，并以 `data-child-question-id` 标识，**嵌在父题卡片内部**
    // （站点模板：div.exercise-item[data-child-question-id] 位于父题 div.exercise-item 之内）。
    // 若直接 querySelectorAll('.exercise-item') 会把子题一并收进来，导致题卡索引错位、
    // 答案与题目错配。因此必须过滤掉"祖先中已有 .exercise-item"的节点。
    function isElementVisible(el) {
        if (!el) return false;
        if (typeof getComputedStyle === 'function') {
            let cur = el;
            while (cur && cur.nodeType === 1) {
                const st = getComputedStyle(cur);
                if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
                cur = cur.parentElement;
            }
        }
        if (typeof el.getBoundingClientRect === 'function') {
            const r = el.getBoundingClientRect();
            if (r && r.width === 0 && r.height === 0) return false;
        }
        return true;
    }

    // 站点 SPA 会把其他章节的 .unit-exercise-preview 保留在 DOM 里（隐藏或移出视口），
    // 不能用 $1('.unit-exercise-preview') 盲取第一个。
    function getActivePreviewRoot() {
        const previews = $(SEL.exercisePreview);
        if (!previews.length) return $1(SEL.readerRoot) || document;
        const vis = previews.filter(isElementVisible);
        const pool = vis.length ? vis : previews;
        if (pool.length === 1) return pool[0];
        const r = parseReaderRoute();
        if (r && r.contentId) {
            const byContent = pool.find(p => {
                let cur = p;
                while (cur) {
                    if (cur.dataset && String(cur.dataset.contentId) === String(r.contentId)) return true;
                    cur = cur.parentElement;
                }
                return false;
            });
            if (byContent) return byContent;
        }
        const vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
        const mid = vh / 2;
        let best = pool[0], bestDist = Infinity;
        for (const p of pool) {
            const rc = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
            if (!rc) continue;
            const dist = rc.bottom < 0 ? (-rc.bottom)
                : (rc.top > vh ? rc.top - vh : Math.abs((rc.top + rc.bottom) / 2 - mid) * 0.01);
            if (dist < bestDist) { bestDist = dist; best = p; }
        }
        return best;
    }

    function getExerciseItems() {
        const root = $1(SEL.readerRoot);
        if (!root) return [];
        const scope = getActivePreviewRoot();
        let items = $(SEL.exerciseItem, scope);
        if (!items.length && scope !== root) items = $(SEL.exerciseItem, root);
        if (!items.length) return [];
        const top = items.filter(el => {
            let p = el.parentElement;
            while (p && p !== root) {
                if (p.classList && p.classList.contains('exercise-item')) return false;
                p = p.parentElement;
            }
            return true;
        });
        const list = top.length ? top : items;
        const vis = list.filter(isElementVisible);
        return vis.length ? vis : list;
    }

    // ============================================================================
    // 5. 题型识别与作答
    // ============================================================================

    // 从题目卡片 DOM 推断题型（选择器取自线上构建产物的类名）
    function detectType(el) {
        if (!el) return null;
        const has = s => !!$1(s, el);
        // 语音类优先判定（其 DOM 特征最独特）
        if (has('.role-play-course-container')) return TYPE.ORAL_ROLEPLAY;
        if (has('.zty-exercise-view-main.listen-repeat-view')) return TYPE.ORAL_FOLLOW;
        if (has('.oral-brief-course-do') || has('.oral-brief-course-done')) return TYPE.ORAL_SPEAK;
        if (has('.drag-drop-container') || has('.drop-zone-item-wrapper') || has('.drag-item')) return TYPE.DRAG_ONE;
        if (has('.judge-main')) return TYPE.JUDGE_HIGH;
        if (has('.judge-option-item')) return $('.judge-option-item', el).length > 1 ? TYPE.JUDGE_HIGH : TYPE.JUDGE;
        if (has('.zty-exercise-item-fill-blank-do') || has('span.zty-exercise-item-fill-blank-do')) return TYPE.FILL;
        if (has('input[type="radio"]') || has('.ant-radio-wrapper') || has('.ant-radio-group')) return TYPE.SINGLE;
        if (has('input[type="checkbox"]') || has('.ant-checkbox-wrapper') || has('.ant-checkbox-group')) return TYPE.MULTIPLE;
        if (has('textarea')) return TYPE.WRITING;
        if (has('input[type="text"]') || has('input:not([type])')) return TYPE.FILL;
        if (has('.ant-select')) return TYPE.DROP_PARA;
        return null;
    }

    // 语音评测类题型：走驰声 chivox 实时评测（wss://cloud.chivox.com + 麦克风采集 + 服务端打分），
    // 结构上无法靠填 DOM 作答，必须真实录音。识别出来是为了明确跳过并告知用户，而非静默失败。
    const SPEECH_TYPES = new Set(SPEECH_TYPE_LIST);
    function isSpeechType(type) { return SPEECH_TYPES.has(type); }
    function cardNeedsSpeech(el) {
        return isSpeechType(detectType(el)) ||
            !!$1('.oral-brief-course-do, .listen-repeat-view, .role-play-course-container, .avatar-view-container', el);
    }

    // 读取卡片内的选项元素
    // 【登录态实测修正】线上选择题里 .option-line 命中数为 0，
    // 真正的选项容器是 antd 的 .ant-radio-wrapper / .ant-checkbox-wrapper；
    // .option-content 属于**拖拽题**的投放项，故降为次选，.option-line 仅作历史兼容。
    function getOptions(el) {
        let opts = $('.ant-radio-wrapper, .ant-checkbox-wrapper', el);
        if (opts.length) return opts;
        opts = $('.option-content', el);
        if (opts.length) return opts;
        opts = $('.option-line', el);
        return opts;
    }

    // 点击选项（优先点内部可聚焦控件，antd 需要点到 input 才触发表单变更）
    function selectOption(optEl) {
        if (!optEl) return false;
        const input = optEl.tagName === 'INPUT' ? optEl : $1('input', optEl);
        if (input) {
            if (input.disabled) return false;
            const isRadio = (input.type || (input.getAttribute && input.getAttribute('type'))) === 'radio';
            const before = Boolean(input.checked);
            try { input.click(); } catch (e) {}
            if (isRadio) {
                // 单选框二次点击是幂等的；若 Vue/antd 监听在外层 wrapper，补一次 clickSeq + change
                if (!input.checked && optEl !== input) clickSeq(optEl);
                try { input.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
            } else if (Boolean(input.checked) === before && optEl !== input) {
                clickSeq(optEl);
            }
            return true;
        }
        const inner = $1('.ant-radio-inner, .option-content', optEl) || optEl;
        return clickSeq(inner);
    }

    // 把"刚写入 DOM 的作答"回写进 currentResp，让 hasUserAnswer() 能立即反映。
    //
    // 【为什么需要】hasUserAnswer() 读的是 currentResp 里的 doRecord，而 doRecord 来自服务端。
    // 填充只改了 DOM 的话，刚填的题仍会被判为「未作答」—— 流程就会停在提交之前，
    // 表现是"AI 已作答但一个请求都不发"。
    //
    // 编码规则与站点 stringifyField 一致（DEVELOPMENT §6.1.1）：
    //   裸串原样 / 非空数组或对象 JSON.stringify / 空数组 → 空串
    function stringifyDoRecord(value) {
        if (value === undefined || value === null) return '';
        if (typeof value === 'string') return value;
        if (Array.isArray(value)) return value.length ? JSON.stringify(value) : '';
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value);
    }

    function markAnswered(q, value, card) {
        if (!q) return;
        // 填空类在站点的线格式是 [{idx, answer}]，idx 就是题干里每个空 span 的 id
        // （实测与 extension[].idx 一致）。若写成裸值数组，服务端会整题判错：
        // 实测提交 ["surrogate","hyena",…] 得到 rightRate 0，而 [{idx,answer},…] 才是正常格式。
        if (card && AI_FILL_TYPES.has(q.type)) {
            let blanks = $('.zty-exercise-item-fill-blank-do', card);
            if (!blanks.length) blanks = $('input[type="text"], input:not([type])', card);
            const vals = Array.isArray(value) ? value : [value];
            if (blanks.length) {
                q.doRecord = JSON.stringify(blanks.map((b, i) => ({
                    idx: b.id || (b.dataset && b.dataset.idx) || String(i),
                    answer: String(vals[i] == null ? '' : vals[i])
                })));
                return;
            }
        }
        q.doRecord = stringifyDoRecord(value);
    }

    // 读取标准答案（来自取题接口的 questionAnswerItemVOList[].answer）
    // 结构：{ questionId, answer, userAnswer, overWriteUserAnswer, answerStatus, analysis }
    function buildAnswerMap(respData) {
        const map = new Map();
        if (!respData) return map;
        const list = respData.questionAnswerItemVOList || [];
        list.forEach(it => {
            const id = toSafeId(it.questionId);
            if (id === null) return;
            map.set(id, {
                answer: it.answer,
                userAnswer: it.userAnswer,
                overWrite: it.overWriteUserAnswer,
                status: it.answerStatus
            });
        });
        return map;
    }

    // 解析 doRecord / answer。
    // 【站点契约，已证实】parseAnswer / parseDoRecord 只对 choice_single 与 judge_basic
    // 走「裸标量」分支；其余题型（**含 judge_advanced**）若为字符串则 JSON.parse。
    function decodeUserAnswer(raw, type) {
        if (raw === undefined || raw === null) return null;
        if (BARE_SCALAR_TYPES.has(type)) return raw;
        if (typeof raw === 'string') { try { return JSON.parse(raw); } catch (e) { return raw; } }
        return raw;
    }

    // 把标准答案（可能是 JSON 字符串）解码为可比较结构
    function decodeAnswer(raw, type) {
        return decodeUserAnswer(raw, type);
    }

    // 填空类的"标准答案"是结构化数组，需要摊平成每个空一个字符串。
    //
    // 【实测】服务端下发的是：
    //   [{"group":"group_1","idx":"…","standardAnswer":"wild","val":"wild"},
    //    {"group":"group_2","idx":"…","standardAnswer":"habitat(s)","val":"habitats; habitat"}, …]
    // 而 applyAnswer 的填空分支按"字符串数组"逐空写入，直接喂会得到 "[object Object]"。
    // 取值优先级：standardAnswer → val 的第一个分号项。
    // 另外有些题是**答案多样**的主观填空（standardAnswer = "Answers will vary."），
    // 这类无法自动作答，返回 null 交由调用方跳过。
    const ANSWER_VARIES_RE = /answers?\s+will\s+vary|answers?\s+may\s+vary|言之有理|答案不唯一/i;

    function pickFirstFillVariant(text) {
        const s = String(text == null ? '' : text).trim();
        if (!s) return '';
        // 先按分号拆（不会误伤普通网址/日期）
        const first = s.split(/\s*[;；]\s*/).map(t => t.trim()).filter(Boolean)[0] || s;
        // 保留 URL/域名路径（含无协议头的 www.englang.com/info_courses、example.com/a）与纯数字日期/分数
        if (/^(?:https?:\/\/|www\.)/i.test(first)
            || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)+$/i.test(first)
            || /^\d+(?:\/\d+)+$/.test(first)) {
            return first;
        }
        const parts = first.split(/\s*[\/／]\s*/).map(t => t.trim()).filter(Boolean);
        return parts[0] || first;
    }

    function normalizeFillAnswer(raw) {
        let v = raw;
        if (typeof v === 'string') {
            const s = v.trim();
            if (!s) return null;
            try { v = JSON.parse(s); } catch (e) { return ANSWER_VARIES_RE.test(s) ? null : pickFirstFillVariant(s); }   // 普通文本答案
        }
        if (Array.isArray(v)) {
            const structured = v.some(x => x && typeof x === 'object' &&
                (x.standardAnswer !== undefined || x.val !== undefined));
            if (!structured) {
                const rawArr = v.map(x => String(x == null ? '' : x).trim());
                if (!rawArr.some(Boolean) || rawArr.some(s => ANSWER_VARIES_RE.test(s))) return null;
                return rawArr.map(pickFirstFillVariant);
            }
            const out = v.map(x => {
                if (!x || typeof x !== 'object') return String(x == null ? '' : x);
                const sa = String(x.standardAnswer == null ? '' : x.standardAnswer).trim();
                if (sa) return sa;
                return String(x.val == null ? '' : x.val).trim();
            });
            // 全部为空、或出现"答案多样"提示 → 无法自动作答
            if (!out.some(s => s)) return null;
            if (out.some(s => ANSWER_VARIES_RE.test(s))) return null;
            return out.map(pickFirstFillVariant);
        }
        if (v && typeof v === 'object') {
            const sa = String(v.standardAnswer == null ? '' : v.standardAnswer).trim();
            if (sa) return ANSWER_VARIES_RE.test(sa) ? null : pickFirstFillVariant(sa);
            const val = String(v.val == null ? '' : v.val).trim();
            return val && !ANSWER_VARIES_RE.test(val) ? pickFirstFillVariant(val) : null;
        }
        return v == null ? null : pickFirstFillVariant(v);
    }

    // ============================================================================
    // 6. AI 答题（支持 OpenAI 与 Anthropic 两种请求格式）
    // ============================================================================

    const AI_STORAGE_KEY = 'tsh_auto_brush_ai';
    let aiConfig = { enabled: false, baseUrl: '', apiKey: '', model: '', format: 'auto' };
    function loadAiConfig() {
        try { const s = secretGet(AI_STORAGE_KEY); if (s) aiConfig = Object.assign(aiConfig, JSON.parse(s)); } catch (e) {}
    }
    function saveAiConfig() {
        try { secretSet(AI_STORAGE_KEY, JSON.stringify(aiConfig)); } catch (e) {}
    }
    function aiEnabled() { return !!(aiConfig.enabled && aiConfig.baseUrl && aiConfig.apiKey && aiConfig.model); }

    // 请求格式：显式指定优先，否则按 baseUrl 推断。
    // 含 /anthropic 的地址走 Messages 格式 —— 例如 DeepSeek 的
    // https://api.deepseek.com/anthropic 与 CommandCode 的 /provider/v1（其模型只接受 Messages）。
    // 【实测】CommandCode 对 /chat/completions 会直接报
    //   Model "…" must be called via /provider/v1/messages (Anthropic Messages shape).
    function aiFormat() {
        const f = aiConfig.format;
        if (f === 'anthropic' || f === 'openai') return f;
        return /anthropic|commandcode/i.test(aiConfig.baseUrl || '') ? 'anthropic' : 'openai';
    }

    // 组装端点：baseUrl 末尾已带 /v1 时不重复追加（两种填法都容错）
    function aiEndpoint() {
        const base = (aiConfig.baseUrl || '').replace(/\/+$/, '');
        const hasVersion = /\/v\d+$/.test(base);
        if (aiFormat() === 'anthropic') return base + (hasVersion ? '/messages' : '/v1/messages');
        return base + (hasVersion ? '/chat/completions' : '/v1/chat/completions');
    }

    // 输出额度（max_tokens）。
    //
    // 【实测】推理模型会先用大量输出 token 写思维链，额度给小了会导致
    // **思维链吃光额度、正文一个字都不产出**（stop_reason = max_tokens）：
    //   max_tokens=4096  → thinking 17271 字，text 为空        ✗
    //   max_tokens=8192  → thinking 5762 字 + 正文正常         ✓
    //   max_tokens=32000 → 正常，但模型思考更久
    // 所以默认给足；可用 aiConfig.maxTokens 覆盖。
    function aiMaxTokens() {
        const n = Number(aiConfig.maxTokens);
        if (Number.isFinite(n) && n >= 1024) return Math.floor(n);
        return 16384;
    }

    async function aiAsk(prompt, runId) {
        throwIfCancelled(runId);
        if (!aiEnabled()) return null;
        const fmt = aiFormat();
        const url = aiEndpoint();
        try {
            let headers, body;
            if (fmt === 'anthropic') {
                // Anthropic Messages：鉴权用 x-api-key，另需 anthropic-version
                headers = {
                    'Content-Type': 'application/json',
                    'x-api-key': aiConfig.apiKey,
                    'anthropic-version': '2023-06-01'
                };
                body = {
                    model: aiConfig.model,
                    max_tokens: aiMaxTokens(),
                    temperature: 0.1,
                    messages: [{ role: 'user', content: prompt }]
                };
                // 【实测】不要禁用思维链。
                // deepseek-flash 等推理模型会先输出很长的 thinking；禁用后虽然快（0.9s），
                // 但答案质量明显下降（把整句当答案，而非题目要的词/短语）。
                // 正确做法是**给足输出额度**让思维链自然跑完。
                // 至于「额度被思维链吃光导致无正文」：那是额度不足所致，
                // 实测 4096 时 thinking 17271 字把额度耗尽、text 为空；
                // 8192 起即正常产出，故默认取更大的值（见 aiMaxTokens()）。
                if (aiConfig.thinking === 'off') body.thinking = { type: 'disabled' };
            } else {
                headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + aiConfig.apiKey };
                body = {
                    model: aiConfig.model,
                    messages: [{ role: 'user', content: prompt }],
                    temperature: 0.1,
                    max_tokens: aiMaxTokens()
                };
            }
            const resp = await httpPost(url, headers, JSON.stringify(body), 90000, runId);
            throwIfCancelled(runId);
            if (!resp.ok) {
                let detail = '';
                try { detail = (await resp.text()).slice(0, 160); } catch (e) {}
                throw new Error('HTTP ' + resp.status + (detail ? ' ' + detail : ''));
            }
            const data = await resp.json();
            let c = '';
            if (fmt === 'anthropic') {
                // 只取 text 块；thinking 块不是答案正文
                c = Array.isArray(data && data.content)
                    ? data.content.filter(x => x && x.type === 'text').map(x => x.text || '').join('')
                    : '';
                if (!c.trim()) {
                    const kinds = Array.isArray(data && data.content) ? data.content.map(x => x && x.type) : [];
                    log('AI 无正文输出', 'stop=' + (data && data.stop_reason), 'blocks=' + JSON.stringify(kinds));
                    return null;
                }
            } else {
                c = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
            }
            return typeof c === 'string' && c.trim() ? c.trim() : null;
        } catch (e) {
            if (isCancelError(e) || isRunCancelled(runId)) throw makeCancelError();
            const msg = e && e.message ? String(e.message) : '';
            log('AI 请求异常', msg || e);
            const label = e && e.name === 'AbortError' ? '超时' : (/^HTTP\s+\d+/.test(msg) ? msg.slice(0, 60) : '网络');
            status('AI 请求失败（' + label + '）');
            return null;
        }
    }

    // ---- AI 补答 ----
    //
    // 【登录态实测结论 · 2026-10-08，志愿者学生账号实测】
    //   GET  /question/echo/content/{contentId}/answer
    //        → questionVOList[].answer            恒为 ""（抽样 40 个内容项，40/40 为空）
    //        → questionAnswerItemVOList[].answer  **仅在答错累计到 errorNumShow 次后**
    //                                             由服务端下发标准答案（见 §11.3）
    //   POST /question/submit/answer
    //        → 响应 answer 同为 ""，只回 rightRate 表示对错
    //
    // 即：**标准答案不是没有，而是有门槛**。因此存在两条拿分的路：
    //   · AI 补答（本条）—— 一次答对，最快
    //   · 试错取答案（retryUntilAnswer）—— 站点直接给答案，但要先答错若干次
    // 两者可并存：AI 优先，未覆盖的题再由试错兜底（仅限闯关模式）。
    //
    // 未配置 AI 且模式不安全时，脚本**不伪造作答**：提交空答案只会撞站点前端硬门禁
    // （请完成所有习题后再提交），徒增无效请求 —— 此时明确停下并告知用户。

    const AI_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const AI_FILL_TYPES = new Set([TYPE.FILL, TYPE.FILL_DIALOG, TYPE.FILL_IMAGE, TYPE.FILL_CLOZE, TYPE.FILL_CLOZE_MN]);
    const AI_ESSAY_TYPES = new Set([TYPE.WRITING, TYPE.TRANSLATE, TYPE.QA]);

    // 判断是否「主观题」——决定用 AI 还是用轮询。
    //
    // 【实测依据】两条路互补，混用只是浪费：
    //   · 客观题（obSub === 'ob'）：服务端会下发权威 standardAnswer，轮询即可拿到，
    //     且比 AI 更准（实测同一题 AI 五个空全错，轮询拿到的全对），且零 token 成本。
    //   · 主观题（obSub === 'sub'）：answerStatus 恒为 -1，服务端**不下发答案**
    //     （实测返回 "Answers will vary." 或整句参考），轮询对它完全无效 ——
    //     这才是 AI 唯一真正必要的场景。
    function isSubjective(q) {
        if (!q) return false;
        if (q.children && q.children.length) return q.children.some(isSubjective);
        if (String(q.obSub || '').toLowerCase() === 'sub') return true;
        return AI_ESSAY_TYPES.has(q.type);      // 写作 / 翻译 / 问答
    }

    // 依据服务端**实际返回**判断题型性质 —— 比 obSub 标签可靠。
    //
    // 【实测的行为差异】
    //   客观题：answerStatus ∈ {1, 2, 3}（已自动判分），且 answer 会下发标准答案
    //   主观题：answerStatus === -1（服务端不自动判分），answer 不下发
    //           （填空会返回 "Answers will vary." 之类，轮询对它零收益）
    //   语音题：走第三方语音评测，空提交直接 500，answerStatus 始终不存在
    //
    // 返回 'objective' | 'subjective' | null（null = 尚未作答，无从判断）。
    // 用途：首次作答时只能用 obSub 猜；一旦有返回，就应该以行为证据为准，
    // 避免因为站点给了错的标签而把客观题当主观题（白调 AI）或反之（白轮询）。
    function gradedKindOf(item) {
        if (!item) return null;
        // 【易错】两种承载字段名不同，必须都认：
        //   · buildAnswerMap() 产出的项用 `status`（内部短名）
        //   · 接口原始题项用 `answerStatus`
        // 只读其中一个会导致恒为 null —— 分类静默失效，且不报错，极难察觉。
        const raw = item.answerStatus !== undefined ? item.answerStatus : item.status;
        const st = Number(raw);
        if (st === -1) return 'subjective';
        if (st === 1 || st === 2 || st === 3) return 'objective';
        return null;
    }

    function htmlToText(html) {
        if (!html) return '';
        const s = String(html);
        if (typeof DOMParser !== 'undefined') {
            const doc = new DOMParser().parseFromString(s, 'text/html');
            return ((doc.body && doc.body.textContent) || '').replace(/\s+/g, ' ').trim();
        }
        return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    // extension 在接口里是 JSON 字符串；fill_base 等题型为空串，解析失败返回 null
    function parseExtension(q) {
        let ext = q && q.extension;
        if (ext === '' || ext === undefined || ext === null) return null;
        if (typeof ext === 'string') { try { return JSON.parse(ext); } catch (e) { return null; } }
        return ext;
    }

    // 填空题的空位数：题干里的 .zty-exercise-item-fill-blank / data-group-id
    function countBlanks(q) {
        const html = String(q.stem || '');
        const m = html.match(/data-group-id=/g);
        return m ? m.length : 0;
    }

    // 构造给 AI 的题目描述；不支持的题型返回 null
    function buildAIPrompt(q) {
        const type = q.type;
        const stem = htmlToText(q.stem || q.stemNoLabel || '');
        const ext = parseExtension(q);

        // 【关键】听力题的题干往往在音频里，文本 stem 为空 —— 但接口会把音频原文
        // 放在 attachmentList[].script，题干说明放在 instruction。
        // 不喂这两项，AI 只能瞎猜（实测 deepseek 会直接说「missing actual question」）。
        const context = [];
        if (q.instruction) {
            const ins = htmlToText(q.instruction);
            if (ins && ins !== stem) context.push('题目说明：' + ins);
        }
        const scripts = (q.attachmentList || [])
            .map(a => a && a.script ? htmlToText(a.script) : '')
            .filter(Boolean);
        if (scripts.length) context.push('听力原文/材料：\n' + scripts.join('\n---\n'));
        if (q.material) {
            const mat = htmlToText(q.material);
            if (mat) context.push('材料：' + mat);
        }

        if (type === TYPE.SINGLE || type === TYPE.MULTIPLE) {
            const opts = Array.isArray(ext) ? ext : [];
            if (!opts.length) return null;
            const L = [];
            L.push(type === TYPE.SINGLE ? '这是一道英语单选题（只有一个正确选项）。' : '这是一道英语多选题（可能有多个正确选项）。');
            if (stem) L.push('题目：' + stem);
            context.forEach(c => L.push(c));
            L.push('选项：');
            opts.forEach((o, i) => L.push(AI_LETTERS[i] + '. ' + htmlToText(o.val)));
            L.push('');
            L.push(type === TYPE.SINGLE
                ? '只回答一个选项字母，例如：B'
                : '只回答选项字母，多个用逗号分隔，例如：A,C。注意：多选题务必给出全部正确选项。');
            return L.join('\n');
        }

        if (type === TYPE.JUDGE) {
            const L = ['这是一道英语判断题。'];
            if (stem) L.push('题目：' + stem);
            context.forEach(c => L.push(c));
            L.push('');
            L.push('只回答 A 或 B：A 表示正确，B 表示错误。');
            return L.join('\n');
        }

        if (type === TYPE.JUDGE_HIGH) {
            const L = ['这是一道英语多小题判断题（每题回答 T 表示正确，F 表示错误）。'];
            if (stem) L.push('题目：' + stem);
            const topics = ext && Array.isArray(ext.topic) ? ext.topic : [];
            topics.forEach((t, i) => {
                const txt = htmlToText(typeof t === 'string' ? t : (t.val || t.title || t.stem || ''));
                if (txt) L.push((i + 1) + '. ' + txt);
            });
            context.forEach(c => L.push(c));
            L.push('');
            L.push('每行只写一个字母 T 或 F，不要编号，不要解释。');
            return L.join('\n');
        }

        if (AI_FILL_TYPES.has(type)) {
            const n = countBlanks(q);
            const L = ['这是一道英语填空题，请根据句意填出每个空。'];
            if (stem) L.push('题目：' + stem);
            context.forEach(c => L.push(c));
            L.push('');
            L.push(n > 0
                ? '共有 ' + n + ' 个空。每行只写一个空的答案，不要编号，不要解释。'
                : '每行只写一个空的答案，不要编号，不要解释。');
            return L.join('\n');
        }

        if (AI_ESSAY_TYPES.has(type)) {
            const what = type === TYPE.WRITING ? '英语写作'
                : (type === TYPE.TRANSLATE ? '英汉互译' : '英语问答题');
            const L = ['这是一道' + what + '题，请直接给出答案正文。'];
            if (stem) L.push('题目：' + stem);
            context.forEach(c => L.push(c));
            L.push('');
            L.push('只输出答案正文本身，不要任何解释或前后缀。');
            return L.join('\n');
        }

        return null;
    }

    // 把 AI 的自由文本解析成 applyAnswer 需要的 value
    function aiAnswerToValue(reply, q) {
        const type = q.type;
        const raw = String(reply == null ? '' : reply).trim();
        if (!raw) return null;
        const ext = parseExtension(q);

        if (type === TYPE.SINGLE || type === TYPE.MULTIPLE) {
            const opts = Array.isArray(ext) ? ext : [];
            const maxLen = opts.length > 0 ? opts.length : AI_LETTERS.length;
            // 去掉常见前缀（避免 "Answer: B" 把 A/N/S/W/E/R 当成选项）
            const cleaned = raw.replace(/^\s*(?:answer|answers|ans|答案|正确答案)\s*[:：]?\s*/i, '').trim();
            let letters;
            if (/^[A-Za-z,\s、;；]+$/.test(cleaned)) {
                letters = cleaned.toUpperCase().match(/[A-Z]/g) || [];
            } else {
                const matches = cleaned.toUpperCase().match(/\b[A-Z]\b/g) || [];
                letters = matches;
            }
            letters = letters.filter(l => {
                const idx = AI_LETTERS.indexOf(l);
                return idx >= 0 && idx < maxLen;
            });
            // 兜底：AI 直接回了选项原文
            if (!letters.length && opts.length) {
                const hits = [];
                opts.forEach((o, i) => {
                    const txt = htmlToText(o && o.val);
                    if (txt && raw.toLowerCase().indexOf(txt.toLowerCase()) >= 0) hits.push(i);
                });
                if (hits.length) {
                    return type === TYPE.MULTIPLE ? hits.map(i => optionValue(opts, i)) : optionValue(opts, hits[0]);
                }
                return null;
            }
            if (!letters.length) return null;
            // 去重并保序
            letters = letters.filter((v, i) => letters.indexOf(v) === i);
            const vals = letters.map(l => optionValue(opts, AI_LETTERS.indexOf(l)));
            return type === TYPE.MULTIPLE ? vals : vals[0];
        }

        if (type === TYPE.JUDGE) {
            // 站点判断题的提交值是裸标量 "1"(正确) / "0"(错误)；中文词后不用 \b，避免遇中文标点失效
            const end = '(?:$|\\s|[.,，。、!！:：)）])';
            if (new RegExp('^\\s*(?:A|T|TRUE|对|正确|是)' + end, 'i').test(raw)) return '1';
            if (new RegExp('^\\s*(?:B|F|FALSE|错|错误|否)' + end, 'i').test(raw)) return '0';
            return null;
        }

        if (type === TYPE.JUDGE_HIGH) {
            const optList = ext && Array.isArray(ext.option) ? ext.option : [];
            const findVal = (isTrue) => {
                const re = isTrue ? /^(T|TRUE|对|正确|1)$/i : /^(F|FALSE|错|错误|0)$/i;
                const hit = optList.find(o => o && re.test(String(o.val || '').trim()));
                return hit && hit.idx ? String(hit.idx) : (isTrue ? 'T' : 'F');
            };
            const lines = raw.split(/\r?\n/)
                .map(s => s.replace(/^\s*(?:\d+[.、)]|[-*])\s*/, '').trim())
                .filter(Boolean);
            const out = [];
            for (const line of lines) {
                if (/^(?:T|TRUE|A|对|正确|是)(?:$|\s|[.,，。])/i.test(line)) out.push(findVal(true));
                else if (/^(?:F|FALSE|B|错|错误|否)(?:$|\s|[.,，。])/i.test(line)) out.push(findVal(false));
            }
            return out.length ? out : null;
        }

        if (AI_FILL_TYPES.has(type)) {
            const parts = raw.split(/\r?\n/)
                .map(s => s.replace(/^\s*(?:\d+[.、)]|[-*])\s*/, '').trim())
                .filter(Boolean);
            if (!parts.length) return null;
            return parts.length > 1 ? parts : parts[0];
        }

        if (AI_ESSAY_TYPES.has(type)) {
            return { answer: raw, annex: [] };
        }

        return null;
    }

    // 选项 i 对应的站点提交值：优先 extension[].idx（实测为 UUID），缺失时退回下标
    function optionValue(opts, i) {
        const o = opts[i];
        if (o && o.idx !== undefined && o.idx !== null && o.idx !== '') return String(o.idx);
        return String(i);
    }

    // 对给定题目逐题调用 AI 并写入 DOM（支持组合题展开为子题）
    async function fillByAI(questions, runId, expectedRoute) {
        throwIfCancelled(runId);
        if (currentRespKey && !assertRouteMatches(expectedRoute, 'AI 补答')) return { filled: 0, total: 0, failed: ['章节已切换'] };
        const list = (currentResp && currentResp.questionVOList) || [];
        const wantedLeaves = flattenLeafQuestions(questions);
        if (!wantedLeaves.length) return { filled: 0, total: 0, failed: [] };

        const allPairs = getQuestionCardPairs(list.length ? list : questions);
        const cardById = new Map();
        allPairs.forEach(({ q, card }) => { if (q && card) cardById.set(String(q.id), card); });

        let filled = 0;
        const failed = [];
        for (const q of wantedLeaves) {
            throwIfCancelled(runId);
            const card = cardById.get(String(q.id)) || null;
            if (!card) { failed.push(q.type + '#' + q.id + '（未找到题卡）'); continue; }

            const prompt = buildAIPrompt(q);
            if (!prompt) { failed.push(q.type + '#' + q.id + '（题型暂未支持）'); continue; }

            const reply = await aiAsk(prompt, runId);
            throwIfCancelled(runId);
            if (!reply) { failed.push(q.type + '#' + q.id + '（AI 无响应）'); continue; }

            const value = aiAnswerToValue(reply, q);
            if (value === null) { failed.push(q.type + '#' + q.id + '（答案解析失败）'); continue; }

            const ok = await applyQuestionValue(card, q.type, value, runId);
            throwIfCancelled(runId);
            if (ok) { markAnswered(q, value, card); filled++; } else failed.push(q.type + '#' + q.id + '（写入失败）');
            await sleep(rnd(400, 900), runId);   // 控制节奏，避免触发站点限流
        }
        return { filled, total: wantedLeaves.length, failed };
    }

    // ============================================================================
    // 7. 章节推进
    // ============================================================================

    // 点击分页按钮：dir='next' | 'prev'
    //
    // 【关键契约，已证实】阅读器内部**完全不改 URL**（全文无 location/href/history 写入）。
    // 翻页只改内存状态：左按钮 `Se--`、右按钮 `Se++`，由 watcher 触发滚动与内容切换。
    // 因此 URL 变化**不能**作为翻页判据，只能靠页面内容签名与分页计数文本。
    //
    // 另：右按钮在下一条目 lock 为真时 `disabled`（闯关模式未达标），此时视为无法前进。
    async function clickPagination(dir, runId) {
        throwIfCancelled(runId);
        const btns = $(SEL.paginationBtn);
        if (!btns.length) return false;

        // 站点用 pagination-left / pagination-right 图标类区分方向
        let target = null;
        for (const b of btns) {
            const isLeft = !!$1('.pagination-left', b) || /left/i.test(b.className);
            const isRight = !!$1('.pagination-right', b) || /right/i.test(b.className);
            if (dir === 'next' && isRight) target = b;
            if (dir === 'prev' && isLeft) target = b;
        }
        // 兜底：按位置取首/尾按钮
        if (!target && dir === 'next' && btns.length >= 2) target = btns[btns.length - 1];
        if (!target && dir === 'prev' && btns.length >= 2) target = btns[0];
        if (!target) return false;

        // 站点自身用 disabled 表达"不可前进"（含 lock 未解锁）
        if (target.disabled || target.getAttribute('disabled') !== null) return false;

        const beforeCounter = paginationCounter();
        const beforeSig = pageSignature();
        clickSeq(target);

        for (let i = 0; i < 30; i++) {
            await sleep(200, runId);
            // 判据 1：分页计数文本变化（如 "3/42" → "4/42"）—— 最直接、最可靠
            const c = paginationCounter();
            if (c && c !== beforeCounter) return true;
            // 判据 2：页面内容签名变化（激活节点 / contentId / 正文长度）
            if (pageSignature() !== beforeSig) return true;
        }
        return false;
    }

    // 读取分页计数文本。
    // 【登录态实测修正】原注释描述的
    //   div[ button(左), span(计数), span.pagination-btn-wrap[button(右)] ]
    // 与线上不符：.pagination-btn-wrap 命中数为 0。
    // 实测真实结构为单一容器：
    //   div.preview-pagination[ button.pagination-btn, button.pagination-btn, span.pagination-text ]
    // 计数文本形如 "25/377"（实测样例）。
    function paginationCounter() {
        // 优先：直接按站点类名取
        const direct = $1('.pagination-text');
        if (direct) {
            const s = (direct.textContent || '').trim();
            if (/^\d+\s*\/\s*\d+$/.test(s)) return s;
        }
        // 其次：从容器（.preview-pagination）的子节点里找 n/m 形态
        const wrap = $1(SEL.paginationWrap) || $1('.pagination-btn-wrap') || $1(SEL.paginationBtn);
        if (!wrap) return '';
        const parent = wrap.parentElement;
        for (const scope of [wrap, parent]) {
            if (!scope) continue;
            for (const c of Array.from(scope.children)) {
                const s = (c.textContent || '').trim();
                if (/^\d+\s*\/\s*\d+$/.test(s)) return s;
            }
        }
        // 兜底：从容器自身文本里提取
        const m = (wrap.textContent || '').match(/(\d+)\s*\/\s*(\d+)/);
        return m ? m[0] : '';
    }

    // 页面内容签名：用于判断翻页是否真的生效（不依赖 URL 变化）
    function pageSignature() {
        const activeChapter = $1('.chapter-section.active, .chapter-section.course.active, .chapter-section[data-active="true"]');
        const firstItem = $1(SEL.contentItem);
        const counter = paginationCounter();
        return [
            activeChapter && activeChapter.dataset && activeChapter.dataset.catalogId,
            firstItem && firstItem.dataset && firstItem.dataset.contentId,
            counter,
            $1(SEL.exercisePreview) ? getExerciseItems().length : 0,
            // 内容文本长度作为兜底信号（整章滚动时文本会变）
            ($1(SEL.readerRoot) ? ($1(SEL.readerRoot).textContent || '').length : 0)
        ].join('|');
    }

    // ============================================================================
    // 8. 答题主流程
    // ============================================================================

    let lastAnswerMap = new Map();  // 最近一次取题拿到的标准答案
    let currentResp = null;         // 最近一次取题响应
    let currentRespKey = '';        // currentResp 所属章节的 bizId|contentType|contentId
    let currentRespRoute = null;    // 拉取 currentResp 时的路由快照

    // 复刻站点 T()/E()：把 questionAnswerItemVOList 合并进 questionVOList 元素。
    //
    // 【为什么必须做】`doRecord` / `overWriteUserAnswer` / `userAnswer` 只存在于
    // questionAnswerItemVOList 的元素上；questionVOList 的元素里根本没有这些字段。
    // 站点前端会先把两者按 questionId 合并（见 src-DZ23PK2 的 T/E），再据此判断
    // 「这题答过没有」。引擎此前漏了这一步，导致 hasUserAnswer() 恒为 false ——
    // 已作答的题也会被当成未答，从而反复重做。
    function mergeAnswerItems(data) {
        if (!data) return data;
        const list = data.questionVOList || [];
        const items = data.questionAnswerItemVOList || [];
        const byId = new Map();
        items.forEach(it => byId.set(String(it.questionId), it));
        const apply = (q) => {
            const n = byId.get(String(q.id));
            if (n) {
                q.doRecord = n.overWriteUserAnswer || n.userAnswer || '';
                q.answer = n.answer || '';
                q.answerStatus = n.answerStatus;
                q.analysis = n.analysis;
                q.assessStatus = n.assessStatus;
            }
            if (q.children && q.children.length) q.children.forEach(apply);
        };
        list.forEach(apply);
        return data;
    }

    // 拉取当前章节题目（含标准答案）
    async function loadCurrentExercise(runId) {
        throwIfCancelled(runId);
        const r = parseReaderRoute();
        if (!r || !r.contentId) return null;
        const reqKey = routeKeyOf(r);
        const resp = await apiGetExercise(r.contentId, r.contentType, r.bizId, null, runId);
        throwIfCancelled(runId);
        // 异步返回后再次核对当前路由，防止章节 A 的旧响应写入章节 B
        const nowKey = routeKeyOf(parseReaderRoute());
        if (nowKey !== reqKey) {
            log('废弃过期取题响应（路由已切换）', { expected: reqKey, current: nowKey });
            return null;
        }
        if (!resp || resp.code !== 200 || !resp.data) {
            // 601 = 非习题项（文本/图片/音频等阅读块），视为无题页直接跳过，不计入取题失败
            if (resp && resp.code === 601) {
                currentResp = { questionVOList: [], questionAnswerItemVOList: [], answerCount: 0 };
                currentRespKey = reqKey;
                currentRespRoute = r;
                lastAnswerMap = new Map();
                return currentResp;
            }
            status('取题失败：' + (resp && resp.message ? resp.message : '未知错误'));
            return null;
        }
        mergeAnswerItems(resp.data);        // ← 先合并，hasUserAnswer() 才能正确判断
        currentResp = resp.data;
        currentRespKey = reqKey;
        currentRespRoute = r;
        lastAnswerMap = buildAnswerMap(resp.data);
        const n = (resp.data.questionVOList || []).length;
        const k = lastAnswerMap.size;
        const done = (resp.data.questionVOList || []).filter(hasUserAnswer).length;
        log('取题成功：题目 ' + n + '，已答 ' + done + '，答案条目 ' + k, resp.data);
        return resp.data;
    }

    // 判断某道题是否已有作答
    // 判定某道题（含子题）是否已有作答。
    // 站点契约：createDoRecord 按题型给空初值 —— 裸串题型为 ''，多数题型为 []，
    // 主观题为 {answer:'',annex:[]}，角色扮演为 {roleId:'',answer:[]}。
    // 组合题需递归看所有子题（全部有作答才算整题已答）。
    function flattenLeafQuestions(list) {
        const out = [];
        const walk = (arr) => {
            (arr || []).forEach(q => {
                if (!q) return;
                if (q.children && q.children.length) walk(q.children);
                else out.push(q);
            });
        };
        walk(list);
        return out;
    }

    function getQuestionCardPairs(list) {
        const items = getExerciseItems();
        const pairs = [];
        const collect = (q, card) => {
            if (!q) return;
            if (q.children && q.children.length) {
                const childCards = card
                    ? $('.exercise-item', card).filter(c => c !== card && c.parentElement !== null)
                    : [];
                const keyed = childCards.filter(c => c.dataset && c.dataset.childQuestionId !== undefined);
                const pool = keyed.length ? keyed : childCards;
                q.children.forEach((cq, ci) => {
                    const cc = pool.find(c => c.dataset && String(c.dataset.childQuestionId) === String(cq.id))
                        || pool[ci] || null;
                    collect(cq, cc);
                });
                return;
            }
            pairs.push({ q, card });
        };
        (list || []).forEach((q, i) => {
            if (!q) return;
            const card = items.find(c => c.dataset && String(c.dataset.questionId) === String(q.id)) || items[i] || null;
            collect(q, card);
        });
        return pairs;
    }

    function hasUserAnswer(q) {
        if (!q) return false;
        if (q.children && q.children.length) {
            return q.children.every(hasUserAnswer);
        }
        const type = q.type;
        const raw = (q.doRecord !== undefined && q.doRecord !== null && q.doRecord !== '')
            ? q.doRecord
            : q.overWriteUserAnswer || q.userAnswer || '';

        if (raw === '' || raw === null || raw === undefined) return false;

        let v = raw;
        if (typeof v === 'string' && !BARE_SCALAR_TYPES.has(type)) {
            const s = v.trim();
            if (!s) return false;
            try { v = JSON.parse(s); } catch (e) { return true; }   // 非 JSON 的裸串视为已答
        }
        if (typeof v === 'string') return v.trim().length > 0;
        if (Array.isArray(v)) {
            if (!v.length) return false;
            // 填空/拖拽结构化数组 [{idx, answer}]：每项都需有非空 answer（避免 [{"idx":"1","answer":""}] 误判为已答）
            if (v.some(x => x && typeof x === 'object' && 'answer' in x)) {
                return v.every(x => {
                    if (!x || typeof x !== 'object') return false;
                    const a = x.answer;
                    if (Array.isArray(a)) return a.length > 0 && a.some(t => String(t == null ? '' : t).trim() !== '');
                    return a !== undefined && a !== null && String(a).trim() !== '';
                });
            }
            return v.some(x => x !== undefined && x !== null && String(x).trim() !== '');
        }
        if (typeof v === 'object') {
            // 主观题 {answer, annex} / 角色扮演 {roleId, answer}
            const ans = v.answer;
            if (Array.isArray(ans)) return ans.length > 0;
            if (typeof ans === 'string') return ans.trim().length > 0;
            if (ans !== undefined && ans !== null) return true;
            return Object.keys(v).some(k => {
                const x = v[k];
                if (Array.isArray(x)) return x.length > 0;
                if (typeof x === 'string') return x.trim().length > 0;
                return x !== undefined && x !== null;
            });
        }
        return true;
    }

    // 统一按题型把答案值写入 DOM（兼容同步与异步题型）
    async function applyQuestionValue(card, type, value, runId) {
        throwIfCancelled(runId);
        if (type === TYPE.DROP_PARA || type === TYPE.DROP_IMG) {
            return await applyDropdownAnswer(card, value, runId);
        }
        if (type === TYPE.MULTIPLE) {
            return await applyMultipleAnswer(card, value, runId);
        }
        return applyAnswer(card, type, value);
    }

    // 从填空题的 doRecord（可能是 [{idx, answer}] JSON 串或字符串数组）提取逐空文本
    function extractFillRecordValues(raw, card) {
        let v = raw;
        if (typeof v === 'string') {
            const s = v.trim();
            if (!s) return null;
            try { v = JSON.parse(s); } catch (e) { return s; }
        }
        if (Array.isArray(v)) {
            if (!v.length) return null;
            if (v.some(x => x && typeof x === 'object' && ('answer' in x || 'idx' in x))) {
                const byIdx = new Map();
                v.forEach((x, i) => {
                    if (!x || typeof x !== 'object') return;
                    const ans = x.answer !== undefined && x.answer !== null ? String(x.answer) : '';
                    if (x.idx !== undefined && x.idx !== null) byIdx.set(String(x.idx), ans);
                    byIdx.set('#' + i, ans);
                });
                let blanks = card ? $('.zty-exercise-item-fill-blank-do', card) : [];
                if (!blanks.length && card) blanks = $('input[type="text"], input:not([type])', card);
                if (blanks.length) {
                    const arr = blanks.map((b, i) => {
                        const key = b.id || (b.dataset && b.dataset.idx) || '';
                        if (key && byIdx.has(String(key))) return byIdx.get(String(key));
                        return byIdx.has('#' + i) ? byIdx.get('#' + i) : '';
                    });
                    return arr.some(s => String(s).trim() !== '') ? arr : null;
                }
                const arr = v.map(x => (x && typeof x === 'object' ? String(x.answer == null ? '' : x.answer) : String(x == null ? '' : x)));
                return arr.some(s => String(s).trim() !== '') ? arr : null;
            }
            return v;
        }
        return v;
    }

    // 点击 Retry 后 DOM 会被站点清空；将已有作答（已答对题、AI 主观题或既有记录）还原回 DOM，避免被占位覆盖或留空撞门禁
    async function restoreExistingAnswersToDOM(qs, skipIds, preservedMap, runId) {
        throwIfCancelled(runId);
        const pairs = getQuestionCardPairs(qs);
        const restoredIds = new Set();
        for (let i = 0; i < pairs.length; i++) {
            throwIfCancelled(runId);
            const { q, card } = pairs[i];
            if (!q || !card) continue;
            const qid = String(q.id);
            if (skipIds && skipIds.has(qid)) continue;
            const raw = (preservedMap && preservedMap.has(qid))
                ? preservedMap.get(qid)
                : ((q.doRecord !== undefined && q.doRecord !== null && q.doRecord !== '')
                    ? q.doRecord
                    : (q.overWriteUserAnswer || q.userAnswer || ''));
            if (raw === '' || raw === null || raw === undefined) continue;
            const type = q.type || detectType(card);
            const value = AI_FILL_TYPES.has(type)
                ? extractFillRecordValues(raw, card)
                : decodeUserAnswer(raw, type);
            if (value === null || value === undefined || value === '') continue;
            if (Array.isArray(value) && !value.length) continue;
            const ok = await applyQuestionValue(card, type, value, runId);
            throwIfCancelled(runId);
            if (ok) {
                markAnswered(q, value, card);
                restoredIds.add(qid);
            }
        }
        return restoredIds;
    }

    // 用标准答案填充当前页面所有题卡（支持组合题递归子题）
    async function fillByAnswerMap(runId, expectedRoute) {
        throwIfCancelled(runId);
        const filledIds = new Set();
        if (currentRespKey && !assertRouteMatches(expectedRoute, '回填答案')) return { filled: 0, total: 0, filledIds };
        const list = (currentResp && currentResp.questionVOList) || [];
        const pairs = getQuestionCardPairs(list);
        if (!pairs.length) return { filled: 0, total: 0, filledIds };
        if (!lastAnswerMap.size) return { filled: 0, total: pairs.length, filledIds };

        let filled = 0;
        for (let i = 0; i < pairs.length; i++) {
            throwIfCancelled(runId);
            const { q, card } = pairs[i];
            if (!q || !card) continue;

            const type = q.type || detectType(card);
            const ans = lastAnswerMap.get(toSafeId(q.id));
            if (!ans || ans.answer === undefined || ans.answer === null || ans.answer === '') continue;

            // 填空类的答案是结构化数组，需要摊平；"答案多样"的主观填空返回 null 跳过
            const value = AI_FILL_TYPES.has(type) ? normalizeFillAnswer(ans.answer) : decodeAnswer(ans.answer, type);
            if (value === null || value === undefined) continue;

            const ok = await applyQuestionValue(card, type, value, runId);
            throwIfCancelled(runId);
            if (ok) {
                markAnswered(q, value, card);
                filled++;
                filledIds.add(String(q.id));
            }
            await sleep(rnd(120, 260), runId);
        }
        return { filled, total: pairs.length, filledIds };
    }

    // 取出卡片内各选项对应的"提交值"。
    // 关键证据（src-DqZ23PK2.js，SingleChoiceCourseDone / 判断分支）：
    //   <RadioGroup value={doRecord}>
    //     {extension.map((e,t) => <Radio value={e.idx}>{yO(t)}. {e.val}</Radio>)}   // 显示字母，值却是 idx
    //     判断题特例：<Radio value="1">A、正确</Radio> <Radio value="0">B、错误</Radio>
    //   单选回显：extension.findIndex(t => t.idx === answer)
    //   多选回显：Array.isArray(answer) && answer.includes(e.idx)
    // 即 answer / doRecord 的线格式是 option 的 **idx 值**，不是字母。
    // 因此优先读 DOM 上真实的 input.value 来匹配，而不是猜字母映射。
    function getOptionValues(card) {
        const opts = getOptions(card);
        return opts.map((o, i) => {
            const input = $1('input', o);
            if (input && input.value !== undefined && input.value !== '') return String(input.value);
            const radio = $1('[value]', o);
            if (radio && radio.getAttribute('value') !== null) return String(radio.getAttribute('value'));
            return String(i);
        });
    }

    // 把答案值解析为"要点击的选项下标"列表。
    // 兼容三种形态：站点 idx 值、字母 A/B、纯下标。
    function resolveOptionIndexes(card, value, explicitOpts) {
        const opts = explicitOpts && explicitOpts.length ? explicitOpts : getOptions(card);
        if (!opts.length) return [];
        const values = opts.map((o, i) => {
            const input = $1('input', o);
            if (input && input.value !== undefined && input.value !== '') return String(input.value);
            const radio = $1('[value]', o);
            if (radio && radio.getAttribute('value') !== null) return String(radio.getAttribute('value'));
            return null;
        });
        const hasRealValues = values.some(v => v !== null);
        const rawList = Array.isArray(value) ? value
            : (typeof value === 'string' && !values.includes(value.trim()) && /[,，\s;；]/.test(value.trim())
                ? value.trim().split(/[,，\s;；]+/).filter(Boolean)
                : [value]);
        const raws = rawList;
        const out = [];
        for (const raw of raws) {
            if (raw === undefined || raw === null) continue;
            const s = String(raw).trim();
            if (!s) continue;
            // 1) 直接匹配 DOM 上的真实提交值（无真实 value 时跳过，避免把合成下标与判断题 0/1 混淆）
            let idx = hasRealValues ? values.indexOf(s) : -1;
            // 2) 数字形态：先当真实 idx 值匹配，再当 0-based 下标
            if (idx < 0 && /^\d+$/.test(s)) {
                const n = Number(s);
                if (hasRealValues) idx = values.indexOf(String(n));
                if (idx < 0 && n >= 0 && n < opts.length) idx = n;
            }
            // 3) 字母形态：转 0-based 下标（仅当答案确实用字母表示时）
            if (idx < 0 && /^[A-Za-z]$/.test(s)) {
                const n = s.toUpperCase().charCodeAt(0) - 65;
                if (n >= 0 && n < opts.length) idx = n;
            }
            // 4) 布尔/中文/T-F 形态（判断题）
            if (idx < 0) {
                if (/^(true|t|对|正确|1)$/i.test(s)) idx = values.indexOf('1') >= 0 ? values.indexOf('1') : 0;
                else if (/^(false|f|错|错误|0)$/i.test(s)) idx = values.indexOf('0') >= 0 ? values.indexOf('0') : 1;
            }
            if (idx >= 0 && idx < opts.length && out.indexOf(idx) < 0) out.push(idx);
        }
        return out;
    }

    // ---- 拖拽类作答（matching_onetoonedrag / matching_onetomanydrag / matching_dragfillblank）----
    //
    // 【站点契约，已证实】事件序列（DragDropOneCourseDo @855532 / 组合式函数 MR @844180）：
    //   dragstart  → dataTransfer.setData('text/plain', item.idx)，effectAllowed='move'
    //   dragover   → preventDefault()，dropEffect='move'
    //   dragenter  → 记录 activeDropZoneId
    //   drop       → 读 dataTransfer.getData('text/plain') 写入 answer
    //
    // 投放区结构：div.drag-drop-container > div.drop-zone-list > div.drop-zone-item-wrapper
    //             （绑定 onDrop / onDragover / onDragenter / onDragleave）
    // 可拖项结构：div.drag-item-list > div.drag-item.drag-item-with-handle[draggable="true"]
    //             （绑定 onDragstart / onDragend）
    //
    // 字段语义（与命名直觉相反，以代码为准）：
    //   extension.drag    → 投放目标（drop-zone-item-wrapper）
    //   extension.dragged → 可拖拽项（drag-item[draggable]）
    //
    // answer 形状：
    //   onetoonedrag / onetomanydrag → [{ idx:"<投放区idx>", answer:["<拖拽项idx>", ...] }]
    //   dragfillblank                → [{ idx:"<blankId>",  answer:"<拖拽项idx>" }]（扁平）
    function applyDragAnswer(card, type, value) {
        try {
            const pairs = normalizeDragPairs(type, value);
            if (!pairs.length) return false;

            if (type === TYPE.DRAG_FILL) {
                // 拖拽填空：目标是题干内的 span.blank-placeholder[data-blank-id]
                let any = false;
                pairs.forEach(p => {
                    const target = $1('.blank-placeholder[data-blank-id="' + p.zone + '"], .inline-answer[data-blank-id="' + p.zone + '"]', card);
                    const src = findDragSource(card, p.item);
                    if (target && src) { simulateDragDrop(src, target, p.item); any = true; }
                });
                return any;
            }

            // 普通拖拽：目标是 div.drop-zone-item-wrapper（按 extension.drag 的 idx 匹配）
            const zones = $('.drop-zone-item-wrapper', card);
            if (!zones.length) return false;
            let any = false;
            pairs.forEach(p => {
                const zone = findDropZone(card, zones, p.zone);
                const src = findDragSource(card, p.item);
                if (zone && src) { simulateDragDrop(src, zone, p.item); any = true; }
            });
            return any;
        } catch (e) {
            log('拖拽作答失败', type, e);
            return false;
        }
    }

    // 归一化拖拽答案为 [{zone, item}]，兼容两种站点形状
    function normalizeDragPairs(type, value) {
        const out = [];
        let v = value;
        if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return out; } }
        if (!Array.isArray(v)) return out;
        v.forEach(entry => {
            if (!entry || entry.idx === undefined) return;
            const zone = String(entry.idx);
            const rawAns = entry.answer !== undefined ? entry.answer : entry.standardAnswer;
            if (type === TYPE.DRAG_FILL) {
                // 扁平：answer 是单项字符串
                const it = Array.isArray(rawAns) ? rawAns[0] : rawAns;
                if (it !== undefined && it !== null && it !== '') out.push({ zone, item: String(it) });
            } else {
                const arr = Array.isArray(rawAns) ? rawAns : [rawAns];
                arr.forEach(it => {
                    if (it !== undefined && it !== null && it !== '') out.push({ zone, item: String(it) });
                });
            }
        });
        return out;
    }

    // 按 extension.drag 的顺序找到投放区（站点按 extension.drag 渲染 drop-zone-item-wrapper）
    function findDropZone(card, zones, zoneIdx) {
        // 优先：按 data 属性匹配（若站点渲染了 idx）
        const byData = $1('[data-idx="' + zoneIdx + '"]', card) ||
            $1('[data-drop-zone-idx="' + zoneIdx + '"]', card);
        if (byData) return byData;
        // 兜底：按 extension.drag 数组下标定位
        const ext = getCardExtension(card);
        if (ext && Array.isArray(ext.drag)) {
            const i = ext.drag.findIndex(d => String(d.idx) === zoneIdx);
            if (i >= 0 && zones[i]) return zones[i];
        }
        return null;
    }

    // 找到可拖拽项元素（按 extension.dragged 的 idx 定位到 div.drag-item[draggable]）
    function findDragSource(card, itemIdx) {
        const draggables = $('.drag-item[draggable="true"], .drag-item', card);
        if (!draggables.length) return null;
        const byData = $1('[data-idx="' + itemIdx + '"]', card);
        if (byData) return byData;
        const ext = getCardExtension(card);
        if (ext && Array.isArray(ext.dragged)) {
            const i = ext.dragged.findIndex(d => String(d.idx) === itemIdx);
            if (i >= 0 && draggables[i]) return draggables[i];
        }
        return null;
    }

    // 从当前题目数据里取 extension（可能为 JSON 字符串；兼容组合题子题）
    function getCardExtension(card) {
        const list = (currentResp && currentResp.questionVOList) || [];
        const id = card && card.dataset ? (card.dataset.childQuestionId || card.dataset.questionId) : null;
        const leaves = flattenLeafQuestions(list);
        const q = (id && (leaves.find(x => String(x.id) === String(id)) || list.find(x => String(x.id) === String(id))))
            || list[getExerciseItems().indexOf(card)];
        if (!q) return null;
        let ext = q.extension;
        if (typeof ext === 'string') { try { ext = JSON.parse(ext); } catch (e) { return null; } }
        return ext || null;
    }

    // 构造并派发完整 DnD 事件序列（含 dataTransfer 桩，因为脚本无法持有真实 DataTransfer）
    function simulateDragDrop(srcEl, dstEl, payload) {
        const dt = makeDataTransfer();
        dt.setData('text/plain', String(payload));

        fireDragEvent(srcEl, 'dragstart', dt);
        fireDragEvent(dstEl, 'dragenter', dt);
        fireDragEvent(dstEl, 'dragover', dt);
        fireDragEvent(dstEl, 'drop', dt);
        fireDragEvent(srcEl, 'dragend', dt);
        return true;
    }

    // 最小 DataTransfer 实现（站点只用到 setData/getData/effectAllowed/dropEffect）
    function makeDataTransfer() {
        const store = {};
        return {
            effectAllowed: '',
            dropEffect: '',
            files: [],
            types: [],
            setData(k, v) { store[k] = String(v); if (this.types.indexOf(k) < 0) this.types.push(k); },
            getData(k) { return store[k] === undefined ? '' : store[k]; },
            clearData() { Object.keys(store).forEach(k => delete store[k]); },
            setDragImage() {}
        };
    }

    // 派发拖拽事件并挂上 dataTransfer（DragEvent 在部分环境不可构造，退回 Event + 属性注入）
    function fireDragEvent(el, type, dt) {
        if (!el) return false;
        let ev;
        try {
            ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
        } catch (e) {
            ev = new Event(type, { bubbles: true, cancelable: true });
        }
        // 兜底：确保 dataTransfer 一定可读（站点直接读 e.dataTransfer）
        try {
            if (!ev.dataTransfer) Object.defineProperty(ev, 'dataTransfer', { value: dt, configurable: true });
        } catch (e) {}
        el.dispatchEvent(ev);
        return true;
    }

    // 把多行判断题（judge_advanced）拆成「每行的选项数组」Array<Element[]>
    // 注意：不能用 $('.ant-radio-wrapper, input[type="radio"]').length === 2，因为 wrapper 内含 input 会算出 4
    function findJudgeRowOptionGroups(card) {
        const rowOpts = (el) => {
            const w = $('.ant-radio-wrapper', el);
            if (w.length) return w;
            const r = $('input[type="radio"]', el);
            if (r.length) return r;
            const o = $('.option-line', el);
            if (o.length) return o;
            return $('label', el);
        };
        const fromContainers = (containers) => containers.map(rowOpts).filter(opts => opts.length >= 2);

        // 1) 显式行容器类名
        let g = fromContainers($('.judge-option-item, .judge-topic-item', card));
        if (g.length) return g;
        // 2) 每行一个 .ant-radio-group
        g = fromContainers($('.ant-radio-group', card));
        if (g.length) return g;
        // 3) 表格行 tr
        g = fromContainers($('tbody tr, tr', card));
        if (g.length) return g;
        // 4) 按 input[type="radio"] 的 name 属性分组
        const radios = $('input[type="radio"]', card);
        const byName = new Map();
        radios.forEach(inp => {
            const name = inp.name || (inp.getAttribute && inp.getAttribute('name')) || '';
            if (!name) return;
            if (!byName.has(name)) byName.set(name, []);
            const wrap = (inp.closest && (inp.closest('.ant-radio-wrapper') || inp.closest('label'))) || inp;
            byName.get(name).push(wrap);
        });
        g = Array.from(byName.values()).filter(opts => opts.length >= 2);
        if (g.length) return g;
        // 5) 含 judge 类名且恰好包含 2 个选项（wrapper 与 input 分开计数）
        const judgeEls = $('[class*="judge"]', card).filter(el => rowOpts(el).length === 2);
        if (judgeEls.length) return judgeEls.map(rowOpts);
        // 6) 无任何行容器但存在偶数个 .ant-radio-wrapper / input[type="radio"]（两两成行 T/F）
        const flat = $('.ant-radio-wrapper', card).length ? $('.ant-radio-wrapper', card) : radios;
        if (flat.length >= 2 && flat.length % 2 === 0) {
            const chunks = [];
            for (let i = 0; i < flat.length; i += 2) chunks.push([flat[i], flat[i + 1]]);
            return chunks;
        }
        return [];
    }

    function findVisibleDropdownOptions() {
        const visible = $('.ant-select-dropdown')
            .filter(d => !d.classList || !d.classList.contains('ant-select-dropdown-hidden'))
            .filter(d => !d.style || d.style.display !== 'none');
        for (let i = visible.length - 1; i >= 0; i--) {
            const opts = $('.ant-select-item-option', visible[i]);
            if (opts.length) return opts;
        }
        return $('.ant-select-item-option');
    }

    function resolveDropdownOption(opts, entry, card) {
        if (!opts.length || entry === undefined || entry === null) return null;
        const raw = (typeof entry === 'object')
            ? (entry.answer !== undefined ? entry.answer
                : (entry.standardAnswer !== undefined ? entry.standardAnswer : entry.val))
            : entry;
        if (raw === undefined || raw === null) return null;
        const s = String(raw).trim();
        if (!s) return null;
        // 1) 按文本精确匹配（或通过 extension idx 映射文本）
        const ext = getCardExtension(card);
        let wantText = s;
        const extOpts = ext && Array.isArray(ext.option) ? ext.option : (Array.isArray(ext) ? ext : []);
        const byIdx = extOpts.find(o => o && String(o.idx) === s);
        if (byIdx && byIdx.val) wantText = htmlToText(byIdx.val);
        const byText = opts.find(o => (o.textContent || '').trim().toLowerCase() === wantText.toLowerCase());
        if (byText) return byText;
        // 2) 按 title / data-idx 匹配
        const byAttr = opts.find(o => (o.getAttribute && (o.getAttribute('title') === wantText || o.getAttribute('data-idx') === s)));
        if (byAttr) return byAttr;
        // 3) 仅在纯数字且在范围内时按 1-based 下标匹配（不再 NaN 静默退回第 0 项）
        if (/^\d+$/.test(s)) {
            const n = Number(s);
            if (n >= 1 && n <= opts.length) return opts[n - 1];
        }
        // 4) 字母 A-Z 匹配（如 "B" -> 第 2 项）
        if (/^[A-Za-z]$/.test(s)) {
            const n = s.toUpperCase().charCodeAt(0) - 65;
            if (n >= 0 && n < opts.length) return opts[n];
        }
        return null;
    }

    async function applyDropdownAnswer(card, value, runId) {
        throwIfCancelled(runId);
        try {
            const selects = $('.ant-select', card);
            if (!selects.length) return false;
            const arr = Array.isArray(value) ? value : [value];
            let any = false;
            for (let i = 0; i < selects.length; i++) {
                throwIfCancelled(runId);
                if (arr[i] === undefined || arr[i] === null) continue;
                clickSeq(selects[i]);
                await sleep(120, runId);
                const opt = resolveDropdownOption(findVisibleDropdownOptions(), arr[i], card);
                if (opt) { clickSeq(opt); any = true; await sleep(80, runId); }
            }
            return any;
        } catch (e) {
            if (isCancelError(e)) throw e;
            log('下拉作答失败', e);
            return false;
        }
    }

    // 多选题异步逐项点击：Ant Design Vue 的 CheckboxGroup 在同一 tick 内连续点击多个选项时，
    // 每次 onChange 会读到尚未刷新的旧 modelValue，导致只有最后一个选项生效（如只勾上 L）。
    async function applyMultipleAnswer(card, value, runId) {
        throwIfCancelled(runId);
        try {
            const opts = getOptions(card);
            const idxs = resolveOptionIndexes(card, value, opts);
            if (!opts.length || !idxs.length) return false;
            let any = false;
            for (let i = 0; i < opts.length; i++) {
                throwIfCancelled(runId);
                const opt = opts[i];
                const shouldCheck = idxs.indexOf(i) >= 0;
                const inp = opt.tagName === 'INPUT' ? opt : $1('input', opt);
                if (inp) {
                    if (inp.disabled) continue;
                    const isChecked = Boolean(
                        inp.checked
                        || (opt.classList && opt.classList.contains('ant-checkbox-wrapper-checked'))
                        || $1('.ant-checkbox-checked', opt)
                    );
                    if (isChecked !== shouldCheck) {
                        if (selectOption(opt)) {
                            any = true;
                            await sleep(70, runId); // 等待 Vue 刷新 CheckboxGroup 的 v-model
                        }
                    } else if (shouldCheck) {
                        any = true;
                    }
                } else if (shouldCheck) {
                    if (selectOption(opt)) {
                        any = true;
                        await sleep(70, runId);
                    }
                }
            }
            return any;
        } catch (e) {
            if (isCancelError(e)) throw e;
            log('多选作答失败', e);
            return false;
        }
    }

    // 按题型把答案写入 DOM
    function applyAnswer(card, type, value) {
        try {
            switch (type) {
                case TYPE.SINGLE:
                case TYPE.JUDGE: {
                    const idxs = resolveOptionIndexes(card, value);
                    if (!idxs.length) return false;
                    return selectOption(getOptions(card)[idxs[0]]);
                }
                case TYPE.JUDGE_HIGH: {
                    // 多小题判断：doRecord 是数组（每子题一个答案，或对象 {idx, answer/standardAnswer/val}）
                    const arr = Array.isArray(value) ? value : [value];
                    const groups = findJudgeRowOptionGroups(card);
                    log('judge_advanced 填充', { groupCount: groups.length, arrLen: arr.length, sample: arr[0] });
                    if (!groups.length) return false;
                    let any = false;
                    groups.forEach((opts, i) => {
                        const entry = arr[i];
                        if (entry === undefined || entry === null) return;
                        const rawVal = (typeof entry === 'object')
                            ? (entry.answer !== undefined ? entry.answer
                                : (entry.standardAnswer !== undefined ? entry.standardAnswer : entry.val))
                            : entry;
                        const idxs = resolveOptionIndexes(card, rawVal, opts);
                        if (idxs.length && opts[idxs[0]]) { selectOption(opts[idxs[0]]); any = true; }
                    });
                    return any;
                }
                case TYPE.FILL:
                case TYPE.FILL_DIALOG:
                case TYPE.FILL_IMAGE:
                case TYPE.FILL_CLOZE:
                case TYPE.FILL_CLOZE_MN: {
                    const blanks = $('.zty-exercise-item-fill-blank-do', card);
                    if (!blanks.length) {
                        const inputs = $('input[type="text"], input:not([type])', card);
                        if (!inputs.length) return false;
                        const arr = Array.isArray(value) ? value : [value];
                        let written = 0;
                        inputs.forEach((inp, i) => {
                            if (arr[i] !== undefined && arr[i] !== null && String(arr[i]).trim() !== '') {
                                if (fillInput(inp, String(arr[i]))) written++;
                            }
                        });
                        return written > 0;
                    }
                    const arr = Array.isArray(value) ? value
                        : (value && typeof value === 'object' ? Object.values(value)
                            : (blanks.length > 1 ? String(value).split('|') : [String(value)]));
                    let written = 0;
                    blanks.forEach((b, i) => {
                        if (arr[i] !== undefined && arr[i] !== null && String(arr[i]).trim() !== '') {
                            if (fillEditable(b, String(arr[i]))) written++;
                        }
                    });
                    return written > 0;
                }
                case TYPE.WRITING:
                case TYPE.TRANSLATE:
                case TYPE.QA:
                case TYPE.CORRECT: {
                    // 主观题：doRecord 形态为 {answer, annex}；答案是文本
                    const text = (value && typeof value === 'object' && !Array.isArray(value))
                        ? (value.answer || '')
                        : (Array.isArray(value) ? value.join('') : String(value || ''));
                    if (!String(text).trim()) return false;
                    const ta = $1('textarea', card);
                    if (ta) return fillInput(ta, String(text));
                    const ce = $1('[contenteditable="true"]', card) ||
                        $1('.zty-exercise-item-fill-blank-do', card);
                    if (ce) return fillEditable(ce, String(text));
                    const inp = $1('input[type="text"], input:not([type])', card);
                    if (inp) return fillInput(inp, String(text));
                    return false;
                }
                case TYPE.DRAG_ONE:
                case TYPE.DRAG_MANY:
                case TYPE.DRAG_FILL: {
                    return applyDragAnswer(card, type, value);
                }
                default:
                    // 未适配题型：记录但不阻断
                    return false;
            }
        } catch (e) {
            log('填充失败', type, e);
            return false;
        }
    }

    // 点击提交/重做按钮（antd a-button；限定在当前可见预览区内）
    function findActionButton(re) {
        const scope = getActivePreviewRoot();
        let fallback = null;
        for (const b of $('button.ant-btn, button', scope)) {
            if (re.test((b.textContent || '').trim())) {
                if (isElementVisible(b)) return b;
                if (!fallback) fallback = b;
            }
        }
        return fallback;
    }
    function findSubmitButton() { return findActionButton(/^(?:Submit|提交)$/i); }
    function findRetryButton() { return findActionButton(/^(?:Retry|重做)$/i); }

    // 提交：优先走页面真实按钮（保证站点状态机同步），失败则回退到直接调接口
    function _getSubmitPerfState() {
        syncObservedRoute();
        return { count: _submitPerfTotal, latest: _lastSubmitPerfEntry };
    }

    function _firstVisibleText(sel) {
        const els = $(sel).filter(isElementVisible);
        for (const el of els) {
            const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) return t;
        }
        return '';
    }

    // 等待点击 Submit 后的可观测结果，区分：confirmed / failed / pending_confirm / unknown
    async function waitForSubmitOutcome(runId, expectedRoute, baseline) {
        const MAX_TICKS = 32; // 32 * 250ms = 8s
        let sawSubmitPerf = false;
        let perfGraceTicks = 0;

        for (let i = 0; i < MAX_TICKS; i++) {
            await sleep(250, runId);
            if (isRateLimited()) {
                return { ok: false, status: 'failed', reason: '触发限流冷却' };
            }
            if (!isRouteStill(expectedRoute)) {
                return { ok: false, status: 'failed', reason: '提交期间页面章节已切换' };
            }

            // 1) 前端校验拦截 / 错误提示 toast
            const errTxt = _firstVisibleText('.ant-message-error, .ant-message-warning, .ant-notification-notice-error');
            if (errTxt && errTxt !== baseline.errTxt && /请完成|未完成|失败|错误|异常|繁忙|频繁|请先|不能为空|无效|拒绝/.test(errTxt)) {
                return { ok: false, status: 'failed', reason: errTxt.slice(0, 60) };
            }

            // 2) 二次确认弹窗
            const confirmModals = $('.ant-modal-confirm').filter(isElementVisible);
            if (confirmModals.length > baseline.confirmCount) {
                return { ok: false, status: 'pending_confirm', reason: '页面弹出二次确认框，等待用户确认' };
            }

            // 3) 明确成功状态转换：Retry 按钮新出现（且 Submit 消失）
            const hasRetryNow = !!findRetryButton();
            const hasSubmitNow = !!findSubmitButton();
            if (!baseline.hadRetry && hasRetryNow && !hasSubmitNow) {
                return { ok: true, status: 'confirmed', reason: '按钮已切换为 Retry' };
            }

            // 4) 填空由作答态 -do 转为查看态 -done
            const scope = getActivePreviewRoot();
            const doneCountNow = $('.zty-exercise-item-fill-blank-done', scope).length;
            if (doneCountNow > baseline.doneCount) {
                return { ok: true, status: 'confirmed', reason: '填空已转为查看态' };
            }

            // 5) 单选/复选由可编辑全部变为禁用（进入查看态）
            if (baseline.enabledInputCount > 0) {
                const inputs = $('.ant-radio-wrapper input, .ant-checkbox-wrapper input, .option-content input', scope);
                if (inputs.length > 0 && inputs.every(inp => inp.disabled)) {
                    return { ok: true, status: 'confirmed', reason: '选项已锁定为查看态' };
                }
            }

            // 6) 明确成功提示 toast
            const okTxt = _firstVisibleText('.ant-message-success, .ant-notification-notice-success');
            if (okTxt && okTxt !== baseline.okTxt && /提交成功|保存成功|作答成功/.test(okTxt)) {
                return { ok: true, status: 'confirmed', reason: okTxt.slice(0, 60) };
            }

            // 7) 辅助观察网络层 /question/submit/answer（HTTP >= 400 明确判失败；否则等 DOM 刷新宽限 2 轮）
            const perfNow = _getSubmitPerfState();
            if (perfNow.count > baseline.submitPerfCount) {
                const newest = perfNow.latest;
                if (newest && typeof newest.responseStatus === 'number' && newest.responseStatus >= 400) {
                    return { ok: false, status: 'failed', reason: 'HTTP ' + newest.responseStatus };
                }
                if (!sawSubmitPerf) { sawSubmitPerf = true; perfGraceTicks = 0; }
                else perfGraceTicks++;
                if (perfGraceTicks >= 2 && !hasSubmitNow) {
                    return { ok: true, status: 'confirmed', reason: '提交请求完成且 Submit 按钮已消失' };
                }
            }
        }
        return { ok: false, status: 'unknown', reason: '超时未检测到提交成功或页面状态变化' };
    }

    // 提交（详细版）：返回 { ok, status: 'confirmed' | 'pending_confirm' | 'failed' | 'unknown', reason }
    async function submitAnswersDetailed(runId, expectedRoute) {
        throwIfCancelled(runId);
        if (!assertRouteMatches(expectedRoute, '提交')) {
            return { ok: false, status: 'failed', reason: '页面章节已切换' };
        }
        const btn = findSubmitButton();
        if (btn && !btn.disabled) {
            const scope = getActivePreviewRoot();
            const baseline = {
                hadRetry: !!findRetryButton(),
                doneCount: $('.zty-exercise-item-fill-blank-done', scope).length,
                enabledInputCount: $('.ant-radio-wrapper input, .ant-checkbox-wrapper input, .option-content input', scope)
                    .filter(inp => !inp.disabled).length,
                confirmCount: $('.ant-modal-confirm').filter(isElementVisible).length,
                errTxt: _firstVisibleText('.ant-message-error, .ant-message-warning, .ant-notification-notice-error'),
                okTxt: _firstVisibleText('.ant-message-success, .ant-notification-notice-success'),
                submitPerfCount: _getSubmitPerfState().count
            };
            status('已触发提交，等待页面确认...');
            clickSeq(btn);
            const outcome = await waitForSubmitOutcome(runId, expectedRoute, baseline);
            log('提交结果', outcome);
            if (!outcome.ok) {
                if (outcome.status === 'pending_confirm') status('等待确认：' + outcome.reason);
                else if (outcome.status === 'unknown') status('提交结果未知：' + outcome.reason);
                else status('提交失败：' + outcome.reason);
            }
            return outcome;
        }
        // 无按钮（可能未答完/已提交）：尝试直接调接口（严格校验 currentResp 归属）
        const r = parseReaderRoute();
        if (!r || !r.contentId || !currentResp || !currentRespKey || currentRespKey !== routeKeyOf(r)) {
            status('无法确认题目数据归属，已中止接口提交');
            return { ok: false, status: 'failed', reason: '无法确认题目数据归属' };
        }
        const qs = currentResp.questionVOList || [];
        if (!qs.length) return { ok: false, status: 'failed', reason: '无题目可提交' };
        const map = new Map();
        // 优先取叶子题的 doRecord（包含刚刚填充的作答，含组合题子题），再退回 answerItem。
        // 顺序不能反 —— 否则刚填的内容会被服务端的旧值盖掉。
        flattenLeafQuestions(qs).forEach(q => {
            const id = toSafeId(q.id);
            if (id === null) return;
            if (q.doRecord !== undefined && q.doRecord !== null && q.doRecord !== '') {
                map.set(id, q.doRecord);
                return;
            }
            const it = (currentResp.questionAnswerItemVOList || []).find(x => String(x.questionId) === String(id));
            if (it) map.set(id, it.overWriteUserAnswer || it.userAnswer || it.answer || '');
        });
        const questionItemList = flattenForSubmit(qs, map);
        const payload = { bizId: r.bizId, contentType: r.contentType, catalogId: r.catalogId, contentId: r.contentId, questionItemList };
        throwIfCancelled(runId);
        const resp = await apiSubmitAnswer(payload, runId);
        throwIfCancelled(runId);
        if (resp && resp.code === 200) {
            currentResp.questionAnswerItemVOList = resp.data || currentResp.questionAnswerItemVOList;
            lastAnswerMap = buildAnswerMap(currentResp);
            await apiMarkContentDone(r.bizId, r.catalogId, r.contentId, runId);
            throwIfCancelled(runId);
            return { ok: true, status: 'confirmed', reason: '接口返回 200' };
        }
        const msg = resp && resp.message ? resp.message : '未知';
        status('提交失败：' + msg);
        return { ok: false, status: 'failed', reason: msg };
    }

    // 兼容布尔返回值接口（仅在已确认成功时返回 true）
    async function submitAnswers(runId, expectedRoute) {
        const res = await submitAnswersDetailed(runId, expectedRoute);
        return !!res.ok;
    }

    // 展平组合题（复刻站点 le() 行为）
    function flattenForSubmit(list, answerMap) {
        const out = [];
        (list || []).forEach(q => {
            if (q.children && q.children.length) {
                out.push(...flattenForSubmit(q.children, answerMap));
                return;
            }
            const qid = toSafeId(q.id);
            out.push({ questionId: qid, userAnswer: answerMap.get(qid) || '' });
        });
        return out;
    }

    // ---- 试错取答案（两种学习模式都启用）----
    //
    // 【机制，实测】服务端只在作答次数累计到 errorNumShow 次后，才在
    // questionAnswerItemVOList[].answer 下发标准答案（见 DEVELOPMENT §11.3）。
    // 因此必须先制造「答错」，才可能拿到答案。
    //
    // 【为什么自由模式也跑】自由模式记「末次」，直觉上试错有风险（中途的错误提交会
    // 成为最终成绩）。但本轮试错流程保证：
    //   1. 每一轮**保持当前最优答案、只补空白**（见本函数内的占位逻辑），不覆盖已有作答；
    //   2. 拿到服务端答案后**立刻回填并再提交一次**闭环。
    // 因此整体是**单调改善**：最坏情况只是停在当前水平，不会比不试错更差；
    // 唯一例外是中途被限流打断，此时成绩停在最后一次提交的值。
    // 闯关模式记「最高」，反复提交本就无副作用。
    //
    // 【真实生效的门禁】只有 `answerRevealThreshold()` 返回有限值（即读到了 errorNumShow）。
    // 读不到课程设置时返回 Infinity → 直接跳过试错。`strat.retrySafe` 仅用于决定提示文案。
    //
    // 【闭环要求】拿到答案后**必须再提交一次正确答案**，否则成绩仍是上一次的错误值。

    function buildDragPlaceholderRecord(card, type) {
        const ext = getCardExtension(card);
        const draggables = $('.drag-item[draggable="true"], .drag-item', card);
        if (!draggables.length) return [];
        const getItemIdx = (i) => {
            const d = draggables[i];
            if (d && d.dataset && d.dataset.idx !== undefined) return String(d.dataset.idx);
            if (ext && Array.isArray(ext.dragged) && ext.dragged[i] && ext.dragged[i].idx !== undefined) {
                return String(ext.dragged[i].idx);
            }
            return String(i);
        };
        if (type === TYPE.DRAG_FILL) {
            const targets = $('.blank-placeholder[data-blank-id], .inline-answer[data-blank-id]', card);
            const out = [];
            for (let i = 0; i < targets.length && i < draggables.length; i++) {
                const zIdx = targets[i].getAttribute ? (targets[i].getAttribute('data-blank-id') || String(i)) : String(i);
                const iIdx = getItemIdx(i);
                simulateDragDrop(draggables[i], targets[i], iIdx);
                out.push({ idx: zIdx, answer: iIdx });
            }
            return out;
        }
        const zones = $('.drop-zone-item-wrapper', card);
        const out = [];
        for (let i = 0; i < zones.length; i++) {
            const di = i < draggables.length ? i : (draggables.length - 1);
            const z = zones[i];
            const zIdx = (z.dataset && (z.dataset.idx !== undefined ? String(z.dataset.idx)
                : (z.dataset.dropZoneIdx !== undefined ? String(z.dataset.dropZoneIdx) : null)))
                || (ext && Array.isArray(ext.drag) && ext.drag[i] && ext.drag[i].idx !== undefined ? String(ext.drag[i].idx) : String(i));
            const iIdx = getItemIdx(di);
            simulateDragDrop(draggables[di], z, iIdx);
            out.push({ idx: zIdx, answer: [iIdx] });
        }
        return out;
    }

    // 给未作答的题填一个"占位答案"，使站点的前端硬门禁（请完成所有习题后再提交）得以通过
    function fillPlaceholder(card, type) {
        try {
            if (type === TYPE.JUDGE_HIGH) {
                const groups = findJudgeRowOptionGroups(card);
                if (!groups.length) {
                    log('judge_advanced 未找到行选项组', {
                        radios: $('input[type="radio"]', card).length,
                        wrappers: $('.ant-radio-wrapper', card).length,
                        trs: $('tr', card).length
                    });
                    return false;
                }
                let any = false;
                groups.forEach(opts => {
                    if (opts.length && selectOption(opts[0])) any = true;
                });
                return any;
            }
            if (type === TYPE.SINGLE || type === TYPE.MULTIPLE || type === TYPE.JUDGE) {
                const opts = getOptions(card);
                if (!opts.length) return false;
                return selectOption(opts[0]);
            }
            if (type === TYPE.FILL || type === TYPE.FILL_DIALOG || type === TYPE.FILL_IMAGE ||
                type === TYPE.FILL_CLOZE || type === TYPE.FILL_CLOZE_MN) {
                const blanks = $('.zty-exercise-item-fill-blank-do', card);
                if (blanks.length) { blanks.forEach(b => fillEditable(b, 'a')); return true; }
                const inputs = $('input[type="text"], input:not([type])', card);
                if (inputs.length) { inputs.forEach(i => fillInput(i, 'a')); return true; }
                return false;
            }
            if (AI_ESSAY_TYPES.has(type)) {
                const ta = $1('textarea', card);
                if (ta) return fillInput(ta, 'a');
                const ce = $1('[contenteditable="true"]', card);
                if (ce) return fillEditable(ce, 'a');
                return false;
            }
            if (type === TYPE.DRAG_ONE || type === TYPE.DRAG_MANY || type === TYPE.DRAG_FILL) {
                return buildDragPlaceholderRecord(card, type).length > 0;
            }
            return false;   // 其余未适配题型交由调用方跳过
        } catch (e) {
            return false;
        }
    }

    // 确保题目处于「作答态」。
    //
    // 【实测】已作答的题会渲染成**查看态**：填空题的元素是
    // span.zty-exercise-item-fill-blank-**done**（done），而不是 zty-exercise-item-fill-blank-**do**（do）。
    // 查看态下题卡没有可写的作答元素，直接填答案会「写入 0 个空」而静默失败，
    // 随后提交的仍是上一轮的旧答案 —— 表现为「拿到了服务端标准答案却拿不到分」。
    // 必须先点 Retry 回到作答态。
    async function ensureEditableState(runId) {
        throwIfCancelled(runId);
        const hasEditable = () => {
            const scope = getActivePreviewRoot();
            if ($1('.zty-exercise-item-fill-blank-do, .drag-drop-container, [contenteditable="true"]', scope)) return true;
            if ($('.ant-select', scope).some(s => !s.classList || !s.classList.contains('ant-select-disabled'))) return true;
            const textControls = $('textarea, input[type="text"], input:not([type])', scope);
            if (textControls.some(el => !el.disabled)) return true;
            const inputs = $('.ant-radio-wrapper input, .ant-checkbox-wrapper input, .option-content input', scope);
            if (inputs.length) return inputs.some(inp => !inp.disabled);
            return !!$1('.ant-radio-wrapper, .option-content', scope);
        };
        // 若页面正显示 Retry 按钮且无 Submit 按钮，说明处于查看态（antd 禁用态单选仍带 .ant-radio-wrapper）
        const retry = findRetryButton();
        const submit = findSubmitButton();
        if (hasEditable() && !(retry && !retry.disabled && !submit)) {
            return true;                       // 已有可写作答元素且非查看态
        }
        if (!retry || retry.disabled) return hasEditable();
        throwIfCancelled(runId);
        clickSeq(retry);
        await sleep(rnd(1500, 2600), runId);
        return hasEditable();
    }

    function fillRemainingPlaceholders(qs, skipIds) {
        const pairs = getQuestionCardPairs(qs);
        if (!pairs.length) return false;
        const hasSkipSet = skipIds instanceof Set;
        pairs.forEach(({ q, card }) => {
            if (!card) return;
            if (hasSkipSet ? skipIds.has(String(q.id)) : (!skipIds && hasUserAnswer(q))) return;
            const t = q.type || detectType(card);
            if (t === TYPE.DRAG_ONE || t === TYPE.DRAG_MANY || t === TYPE.DRAG_FILL) {
                const rec = buildDragPlaceholderRecord(card, t);
                if (rec.length) markAnswered(q, rec, card);
                return;
            }
            if (fillPlaceholder(card, t)) {
                if (t === TYPE.JUDGE_HIGH) {
                    const groups = findJudgeRowOptionGroups(card);
                    const ext = parseExtension(q);
                    const firstExtIdx = ext && Array.isArray(ext.option) && ext.option[0] && ext.option[0].idx;
                    markAnswered(q, groups.map(opts => {
                        const inp = opts[0] && $1('input', opts[0]);
                        if (inp && inp.value) return String(inp.value);
                        return firstExtIdx ? String(firstExtIdx) : 'T';
                    }), card);
                } else if (t === TYPE.MULTIPLE) {
                    markAnswered(q, [getOptionValues(card)[0] || '0'], card);
                } else if (t === TYPE.SINGLE || t === TYPE.JUDGE) {
                    const vals = getOptionValues(card);
                    markAnswered(q, vals[0] || 'a', card);
                } else if (AI_ESSAY_TYPES.has(t)) {
                    markAnswered(q, { answer: 'a', annex: [] }, card);
                } else if (AI_FILL_TYPES.has(t)) {
                    const blanks = $('.zty-exercise-item-fill-blank-do', card);
                    const inputs = blanks.length ? blanks : $('input[type="text"], input:not([type])', card);
                    const cnt = Math.max(1, inputs.length);
                    markAnswered(q, cnt > 1 ? Array(cnt).fill('a') : 'a', card);
                } else {
                    markAnswered(q, 'a', card);
                }
            }
        });
        return true;
    }

    // 循环：填占位 → 提交 → 重新取题 → 直到服务端下发答案 → 填正确答案 → 再提交一次
    async function retryUntilAnswer(route, questions, threshold, runId) {
        throwIfCancelled(runId);
        if (!Number.isFinite(threshold)) return false;
        const maxCalls = threshold + 3;

        // 保留本节中「已答对的客观题」与「已有作答的主观题（如 AI 答案）」，
        // 防止点 Retry 切回作答态后被占位答案覆盖。
        const preservedAnswers = new Map();
        const snapshotPreserved = (qs, ansMap) => {
            flattenLeafQuestions(qs).forEach(q => {
                if (!q || !hasUserAnswer(q)) return;
                const qid = String(q.id);
                if (preservedAnswers.has(qid)) return;
                const a = ansMap ? ansMap.get(toSafeId(q.id)) : null;
                const kind = gradedKindOf(a);
                const isAlreadyCorrect = !!(a && Number(a.status) === 1);
                const isSub = kind === 'subjective' || (kind === null && isSubjective(q));
                if (isAlreadyCorrect || isSub) {
                    const raw = (q.doRecord !== undefined && q.doRecord !== null && q.doRecord !== '')
                        ? q.doRecord
                        : (q.overWriteUserAnswer || q.userAnswer || '');
                    if (raw !== '' && raw !== null && raw !== undefined) {
                        preservedAnswers.set(qid, raw);
                    }
                }
            });
        };

        // 先看服务端有没有已经用 answerStatus === -1 表明这些题不由它自动判分。
        // 若有，试错再多次也拿不到答案，只是白烧提交次数（还可能触发限流）——直接放弃。
        {
            const pre = buildAnswerMap(currentResp);
            const initQs = (currentResp && currentResp.questionVOList) || questions;
            snapshotPreserved(initQs, pre);
            const initLeaves = flattenLeafQuestions(initQs);
            const kinds = initLeaves.map(q => gradedKindOf(pre.get(toSafeId(q.id))));
            if (kinds.length && kinds.every(k => k === 'subjective')) {
                status('这些题服务端不自动判分（answerStatus = -1），试错无法取得答案，跳过轮询');
                return false;
            }
        }

        for (let calls = 0; calls < maxCalls; calls++) {
            throwIfCancelled(runId);
            if (!assertRouteMatches(route, '试错轮询')) return false;
            // 每轮从最新 currentResp 重算题目列表，避免 loadCurrentExercise 替换后引用过期对象
            const curQs = (currentResp && currentResp.questionVOList) || questions;
            const leafQs = flattenLeafQuestions(curQs);
            const map = buildAnswerMap(currentResp);
            snapshotPreserved(curQs, map);

            const expectAnswer = (q) => {
                const a = map.get(toSafeId(q.id));
                if (a && Number(a.status) === 1) return false;        // 已答对，无需再等答案
                const kind = gradedKindOf(a);
                if (kind === 'subjective') return false;              // 行为证据优先
                if (kind === null && isSubjective(q)) return false;   // 尚无判分证据，按标签判断
                if (a && a.answer && AI_FILL_TYPES.has(q.type) && normalizeFillAnswer(a.answer) === null) {
                    return false;                                     // 已下发 "Answers will vary." 等非标准答案，不再空等
                }
                return true;
            };

            const expected = leafQs.filter(expectAnswer);
            if (!expected.length) {
                status('本节无可期望的标准答案，跳过轮询');
                return false;
            }

            const usable = (q) => {
                const a = map.get(toSafeId(q.id));
                if (!a || !a.answer) return false;
                if (AI_FILL_TYPES.has(q.type)) return normalizeFillAnswer(a.answer) !== null;
                return true;
            };
            const missing = expected.filter(q => !usable(q));

            if (!missing.length) {
                // 答案已齐 → 先回到作答态（查看态下无法写入），再填入官方答案并还原保留答案，最后提交
                if (!(await ensureEditableState(runId))) {
                    log('无法进入作答态，放弃回填');
                    return false;
                }
                const r = await fillByAnswerMap(runId, route);
                log('试错取得答案，回填', { filled: r.filled, total: r.total });
                if (!r.filled) return false;
                const latestQs = (currentResp && currentResp.questionVOList) || questions;
                throwIfCancelled(runId);
                // 还原同节已答对题与主观题（如 AI 答案），避免 Retry 清空 DOM 后丢失或撞空提交门禁
                const restored = await restoreExistingAnswersToDOM(latestQs, r.filledIds, preservedAnswers, runId);
                const keepIds = new Set(r.filledIds);
                restored.forEach(id => keepIds.add(id));
                // 仅对仍真正未答的可填题（例如未开 AI 的主观题）补齐占位，绝不覆写已填/已保留题
                fillRemainingPlaceholders(latestQs, keepIds);
                await sleep(rnd(400, 800), runId);
                if (flattenLeafQuestions(latestQs).filter(q => !hasUserAnswer(q)).length) return false;
                if (!assertRouteMatches(route, '回填提交')) return false;
                return await submitAnswers(runId, route);
            }

            // 若当前处于查看态（显示 Retry 且无 Submit），先点 Retry 回到作答态：
            // 先还原已有作答（保留已答对题与 AI 主观题，也沿用错题旧作答），再仅对空白题补占位。
            const inViewState = !!findRetryButton() && !findSubmitButton();
            if (inViewState) {
                if (!(await ensureEditableState(runId))) {
                    log('试错前无法进入作答态，停止轮询');
                    return false;
                }
                throwIfCancelled(runId);
                const latestQs = (currentResp && currentResp.questionVOList) || curQs;
                const restored = await restoreExistingAnswersToDOM(latestQs, new Set(), preservedAnswers, runId);
                if (!fillRemainingPlaceholders(latestQs, restored)) return false;
            } else {
                throwIfCancelled(runId);
                if (!fillRemainingPlaceholders(curQs)) return false;
            }
            const stillEmpty = flattenLeafQuestions((currentResp && currentResp.questionVOList) || curQs).filter(q => !hasUserAnswer(q));
            if (stillEmpty.length) {
                log('试错占位未填满，停止轮询', stillEmpty.map(q => ({ id: q.id, type: q.type })));
                return false;
            }

            await sleep(rnd(600, 1200), runId);                   // 节流：站点无退避，必须自控节奏
            let ok = await submitAnswers(runId, route);
            if (!ok && !inViewState && findRetryButton()) {
                log('直接提交失败，尝试点 Retry 后再试错提交');
                if (await ensureEditableState(runId)) {
                    throwIfCancelled(runId);
                    const latestQs = (currentResp && currentResp.questionVOList) || curQs;
                    const restored = await restoreExistingAnswersToDOM(latestQs, new Set(), preservedAnswers, runId);
                    fillRemainingPlaceholders(latestQs, restored);
                    await sleep(rnd(400, 800), runId);
                    ok = await submitAnswers(runId, route);
                }
            }
            if (!ok) return false;
            throwIfCancelled(runId);
            status('试错取答案 第 ' + (calls + 1) + '/' + maxCalls + ' 次（服务端在答错 ' + threshold + ' 次后下发答案）');

            await sleep(rnd(1600, 2800), runId);
            if (!(await loadCurrentExercise(runId))) return false; // 重新取题，看答案是否已下发
        }
        return false;
    }

    // ============================================================================
    // 9. 学习时长（防空闲熔断）
    // ============================================================================
    //
    // 【关键契约，已证实】站点**自身**已经在自动上报时长，无需脚本代劳：
    //   Be(){ F.value = setInterval(() => { ze() || onSaveStudyTime(catalogId) }, 1e4) }   // 每 10 秒
    //   function ze(){ return Date.now() - Le >= Ede }                                     // Ede = 6e5
    //   Le 由 mousedown/mousemove/wheel/keydown/touchstart/touchmove/scroll 重置
    //
    // 即：只要页面开着且**用户在 10 分钟内有任何交互**，站点自己就会上报。
    // 空闲 ≥ 10 分钟则跳过本次上报（熔断）。
    //
    // 因此脚本的正确职责不是"代刷"，而是**防止空闲熔断**：周期性派发无害的用户活动
    // 事件，让站点自身的计时器保持活跃。这比直接重放上报接口更稳妥——
    // 上报接口体 {bizId, contentType, catalogId} 与站点完全一致，
    // 但由页面自己按节奏发出，不会产生异常密集的请求。
    const STUDY_ACTIVITY_INTERVAL_MS = 60000;   // 每分钟轻推一次，远低于 10 分钟熔断阈值
    const STUDY_ACTIVITY_EVENTS = ['mousemove', 'wheel', 'keydown', 'scroll'];

    let studyTimer = null;
    let studyCount = 0;

    function dispatchStudyActivity() {
        // 派发 capture 阶段的用户活动事件（站点以 {capture:true, passive:true} 监听）
        for (const name of STUDY_ACTIVITY_EVENTS) {
            try {
                const ev = name === 'keydown'
                    ? new KeyboardEvent(name, { bubbles: true, cancelable: true })
                    : (name === 'wheel'
                        ? new WheelEvent(name, { bubbles: true, cancelable: true, deltaY: 0 })
                        : new MouseEvent(name, { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }));
                window.dispatchEvent(ev);
            } catch (e) { /* 事件构造失败不致命 */ }
        }
    }

    function keepAliveTick() {
        dispatchStudyActivity();
        studyCount++;
        status('保活中 第' + studyCount + ' 次（防 10 分钟空闲熔断，站点自身每 10s 上报）');
    }

    function startStudyFarm() {
        if (studyTimer) return;
        const r = parseReaderRoute();
        if (!r) { status('请先进入阅读器页面再开启时长保活'); return; }
        studyCount = 0;
        keepAliveTick();   // 立即推一次，避免刚开启就处于空闲态
        studyTimer = setInterval(() => {
            if (!parseReaderRoute()) { stopStudyFarm(); return; }
            keepAliveTick();
        }, STUDY_ACTIVITY_INTERVAL_MS);
        status('时长保活已开启（站点自身每 10s 上报，本功能仅防空闲熔断）');
    }
    function stopStudyFarm() {
        if (studyTimer) { clearInterval(studyTimer); studyTimer = null; }
        studyCount = 0;
    }

    // ============================================================================
    // 9a. 媒体播放增强（后台播放 / 多开 / 倍速）—— 依据站点判定机制
    // ============================================================================
    //
    // 现行站点（2026-12-15 构建 20261215141100）的判定：
    //   · 音视频内容：播放进度 > 50% 时，组件调用 onSubmitCourseLearningContent 完成
    //     （UnitAudioVideoPreview / UnitArticleLearningPagePreview 的 progress > 50）。
    //   · 文本 / 双语言页：进入视口并持续 1s，由 IntersectionObserver 完成。
    //   · 学习时长：阅读器每 10s 上报，要求 10 分钟内有用户活动
    //     （mousedown/mousemove/wheel/keydown/touchstart/touchmove/scroll 重置），
    //     空闲 10 分钟即熔断。
    //   · 阅读器没有 visibilitychange/blur 监听；播放器只对「限制播放次数」的媒体
    //     做播放互斥（考试/作业），普通课程阅读器不受影响。
    //
    // 因此本模块只做三件事，不伪造媒体进度、不绕过 50% 判定：
    //   1) 调节 <audio>/<video> 的 playbackRate（可选 1 / 1.2 / 1.5 / 2.0，或跟随站点）；
    //   2) 后台/切窗口时媒体若被暂停则续播，并在媒体播放期间自动派发站点认可的活跃事件，
    //      避免 10 分钟空闲熔断（10s 时长上报仍由站点自己完成）；
    //   3) 自动刷课遇到媒体项时真实播放并按站点 >50% 判定推进；自动刷课状态按标签页隔离，
    //      配合“新窗口打开本节”即可多开并行播放。
    // ============================================================================
    const PLAYBACK_CFG_KEY = 'tsh_auto_brush_playback';
    const AUTO_MEDIA_TYPES = new Set([8, 9, 11, 12]); // Audio=8, Video=9, AudioPage=11, VideoPage=12
    const PLAYBACK_ALLOWED_RATES = [0, 1, 1.2, 1.5, 2]; // 0 = 跟随站点
    const DEFAULT_PLAYBACK_CONFIG = { rate: 0, background: true, autoPlayMedia: true };
    let playbackConfig = Object.assign({}, DEFAULT_PLAYBACK_CONFIG);
    let mediaAutoplayBlocked = false;

    function normalizePlaybackConfig(raw) {
        const out = Object.assign({}, DEFAULT_PLAYBACK_CONFIG, (raw && typeof raw === 'object') ? raw : {});
        const rate = Number(out.rate);
        out.rate = PLAYBACK_ALLOWED_RATES.includes(rate) ? rate : 0;
        out.background = out.background !== false;
        out.autoPlayMedia = out.autoPlayMedia !== false;
        return out;
    }
    function loadPlaybackConfig() {
        try {
            const s = localStorage.getItem(PLAYBACK_CFG_KEY);
            if (s) playbackConfig = normalizePlaybackConfig(JSON.parse(s));
        } catch (e) {}
        return playbackConfig;
    }
    function savePlaybackConfig() {
        try { localStorage.setItem(PLAYBACK_CFG_KEY, JSON.stringify(playbackConfig)); } catch (e) {}
    }
    function getPlaybackConfig() { return playbackConfig; }
    function setPlaybackConfig(patch) {
        playbackConfig = normalizePlaybackConfig(Object.assign({}, playbackConfig, patch || {}));
        savePlaybackConfig();
        if (!playbackConfig.background) clearBackgroundResume();
        try {
            Array.from(document.querySelectorAll('audio, video')).forEach(m => {
                watchMedia(m);
                applyRateToMedia(m);
            });
        } catch (e) {}
        updateMediaKeepAliveState();
        return playbackConfig;
    }
    function mediaTargetRate() {
        const r = Number(playbackConfig.rate);
        return (Number.isFinite(r) && r > 0) ? r : null;
    }

    // “限制播放次数”的媒体（作业/考试）由站点严格管理：不调倍速、不续播。
    // 阅读器组件会在播放器所在 .res-item 内渲染 .zty-play-count / .zty-audio-play-count。
    function isLimitedMedia(media) {
        try {
            if (!media || typeof media.closest !== 'function') return false;
            const box = media.closest('.res-item, .unit-media-preview, .article-media');
            return !!(box && box.querySelector('.zty-play-count, .zty-audio-play-count'));
        } catch (e) { return false; }
    }

    function applyRateToMedia(media) {
        if (!media) return;
        const rate = mediaTargetRate();
        if (rate === null || isLimitedMedia(media)) return;
        try {
            if (Math.abs((Number(media.playbackRate) || 1) - rate) > 0.01) media.playbackRate = rate;
            if (Math.abs((Number(media.defaultPlaybackRate) || 1) - rate) > 0.01) media.defaultPlaybackRate = rate;
        } catch (e) {}
    }

    // 视频播放策略：直接把进度条拉到末尾（跳过受限播放次数媒体；音频仍保持正常播放）
    function seekVideoToEnd(v) {
        if (!v || String(v.tagName || '').toUpperCase() !== 'VIDEO' || isLimitedMedia(v)) return false;
        const d = Number(v.duration);
        if (!Number.isFinite(d) || d <= 0) {
            try { if (v.readyState === 0 && typeof v.load === 'function') v.load(); } catch (e) {}
            return false;
        }
        try {
            if ((Number(v.currentTime) || 0) < d) {
                v.currentTime = d;
                ['seeking', 'seeked', 'timeupdate'].forEach(ev => {
                    try { v.dispatchEvent(new Event(ev)); } catch (e) {}
                });
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    const _watchedMedia = new WeakSet();
    function watchMedia(media) {
        if (!media || _watchedMedia.has(media)) return;
        _watchedMedia.add(media);
        // 站点播放器在 loadedmetadata 时会把 playbackRate 重置为自身状态（视频默认 1）；
        // 在 play / canplay / ratechange 时再补一次，保证脚本选择的倍率最终生效。
        ['loadedmetadata', 'canplay', 'play', 'playing', 'ratechange'].forEach(ev => {
            try {
                media.addEventListener(ev, function () {
                    applyRateToMedia(media);
                    updateMediaKeepAliveState();
                });
            } catch (e) {}
        });
        ['pause', 'ended'].forEach(ev => {
            try { media.addEventListener(ev, function () { updateMediaKeepAliveState(); }); } catch (e) {}
        });
        applyRateToMedia(media);
    }

    function getPlayingMedia() {
        let all = [];
        try { all = Array.from(document.querySelectorAll('audio, video')); } catch (e) { return []; }
        return all.filter(m => m && !m.paused && !m.ended && !isLimitedMedia(m));
    }

    let mediaKeepAliveTimer = null;
    function updateMediaKeepAliveState() {
        const need = playbackConfig.background && isReaderPage() && getPlayingMedia().length > 0;
        if (need && !mediaKeepAliveTimer) {
            // 媒体播放期间自动保持“有交互”，让站点自身的 10s 时长上报不因 10 分钟空闲熔断。
            mediaKeepAliveTimer = setInterval(function () {
                if (!(playbackConfig.background && isReaderPage() && getPlayingMedia().length > 0)) {
                    updateMediaKeepAliveState();
                    return;
                }
                dispatchStudyActivity();
            }, STUDY_ACTIVITY_INTERVAL_MS);
            dispatchStudyActivity();
        } else if (!need && mediaKeepAliveTimer) {
            clearInterval(mediaKeepAliveTimer);
            mediaKeepAliveTimer = null;
        }
    }

    // 后台/切窗口续播：切走时记录正在播放的媒体，若站点/播放器随后暂停则短暂重试播放。
    // 只重试原本正在播放的媒体；用户主动暂停不会在可见状态下被抢回。
    let backgroundResumeMedia = new Set();
    let backgroundResumeTimers = [];
    let backgroundResumeArmed = false;

    function clearBackgroundResume() {
        if (backgroundResumeTimers.length) {
            backgroundResumeTimers.forEach(t => clearTimeout(t));
            backgroundResumeTimers = [];
        }
        backgroundResumeMedia = new Set();
        backgroundResumeArmed = false;
    }
    function onBackgroundLoss() {
        if (!playbackConfig.background) return;
        const playing = getPlayingMedia().filter(m => m && m.isConnected !== false);
        if (!playing.length) return;
        clearBackgroundResume();
        backgroundResumeMedia = new Set(playing);
        backgroundResumeArmed = true;
        [250, 1000, 3000, 6000].forEach(ms => {
            const t = setTimeout(function () {
                if (!backgroundResumeArmed || !playbackConfig.background) return;
                backgroundResumeMedia.forEach(m => {
                    if (!m || m.isConnected === false || m.ended || isLimitedMedia(m)) return;
                    // 站点切换章节时会把媒体 currentTime 重置为 0；不要误把旧媒体重新拉起来。
                    if (!(Number(m.currentTime) > 0.1)) return;
                    if (m.paused && typeof m.play === 'function') {
                        try {
                            const p = m.play();
                            if (p && typeof p.catch === 'function') p.catch(() => {});
                        } catch (e) {}
                    }
                });
            }, ms);
            backgroundResumeTimers.push(t);
        });
    }

    let playbackControllerStarted = false;
    let mediaScanTimer = null;
    function scheduleMediaScan() {
        if (mediaScanTimer) return;
        mediaScanTimer = setTimeout(function () {
            mediaScanTimer = null;
            scanMedia();
        }, 250);
    }
    function scanMedia() {
        if (!isReaderPage()) return;
        let list = [];
        try { list = Array.from(document.querySelectorAll('audio, video')); } catch (e) {}
        list.forEach(m => { watchMedia(m); applyRateToMedia(m); });
        updateMediaKeepAliveState();
    }
    function initPlaybackController() {
        if (playbackControllerStarted) return;
        playbackControllerStarted = true;
        try {
            if (typeof MutationObserver !== 'undefined' && document.body) {
                const mo = new MutationObserver(function () { scheduleMediaScan(); });
                mo.observe(document.body, { childList: true, subtree: true });
            }
        } catch (e) {}
        try {
            document.addEventListener('visibilitychange', function () {
                if (document.hidden) onBackgroundLoss(); else clearBackgroundResume();
            }, { capture: true });
        } catch (e) {}
        try {
            window.addEventListener('blur', function () {
                if (!document.hidden) onBackgroundLoss();
            }, { capture: true });
        } catch (e) {}
        try {
            window.addEventListener('focus', function () { clearBackgroundResume(); }, { capture: true });
        } catch (e) {}
        try {
            window.addEventListener('textbook-preview:page-change', function () {
                clearBackgroundResume();
                scheduleMediaScan();
            });
        } catch (e) {}
        scheduleMediaScan();
    }

    // 当前 contentId 对应的内容 DOM（优先），避免误操作 SPA 留在 DOM 中的隐藏旧章节媒体。
    function getCurrentContentRoot() {
        const r = parseReaderRoute();
        if (r && r.contentId) {
            try {
                const el = $1('.content-item[data-content-id="' + String(r.contentId) + '"]');
                if (el) return el;
            } catch (e) {}
        }
        return $1(SEL.readerRoot) || document;
    }
    function getContentMediaElements() {
        const root = getCurrentContentRoot();
        let list = [];
        try { list = Array.from(root.querySelectorAll('audio, video')); } catch (e) { return []; }
        const isItem = !!(root && root.classList && root.classList.contains('content-item'));
        if (!isItem) {
            const visible = list.filter(isElementVisible);
            if (visible.length) list = visible;
        }
        return list;
    }

    // 自动刷课处理“媒体内容页”：真实播放到站点阈值（>50%）后再推进。
    // 返回 'done'（可推进）/ 'wait'（播放中或等待媒体加载）/ 'stop'（章节切换）
    // / null（不是媒体页，走原逻辑）。
    async function handleMediaContent(route, runId) {
        if (!playbackConfig.autoPlayMedia || !route || !route.contentId) return null;
        throwIfCancelled(runId);

        const st = getAutoRun();
        const targetIsMedia = !!(st && st.active && st.currentContentId &&
            String(st.currentContentId) === String(route.contentId) &&
            AUTO_MEDIA_TYPES.has(Number(st.currentType)));

        let allMedia = getContentMediaElements();
        let hasBox = false;
        try {
            const root = getCurrentContentRoot();
            hasBox = !!(root && root.querySelector && root.querySelector('.unit-media-preview, .article-media'));
        } catch (e) {}
        if (!allMedia.length) {
            if (targetIsMedia || hasBox) {
                status('媒体内容加载中（等待音视频元素）...');
                return 'wait';
            }
            return null;
        }

        // 作业/考试中限制播放次数的媒体跳过自动播放、倍速与后台续播
        const media = allMedia.filter(m => !isLimitedMedia(m));
        if (!media.length) {
            status('检测到限制播放次数的媒体（考试/作业），跳过自动播放');
            return null;
        }

        mediaAutoplayBlocked = false;
        let videoSeeked = false;
        const playAttempts = [];
        media.forEach(m => {
            watchMedia(m);
            applyRateToMedia(m);
            if (m.paused && !m.ended && typeof m.play === 'function') {
                try {
                    const p = m.play();
                    if (p && typeof p.then === 'function') {
                        playAttempts.push(Promise.resolve(p).catch(() => { mediaAutoplayBlocked = true; }));
                    }
                } catch (e) { mediaAutoplayBlocked = true; }
            }
            if (seekVideoToEnd(m)) videoSeeked = true;
        });
        if (playAttempts.length) {
            await new Promise((resolve, reject) => {
                let settled = false;
                const runSig = getRunSignal(runId);
                const cleanup = () => {
                    clearTimeout(tid);
                    if (runSig && typeof runSig.removeEventListener === 'function') {
                        runSig.removeEventListener('abort', onAbort);
                    }
                };
                const done = () => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve();
                };
                const onAbort = () => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(makeCancelError());
                };
                const tid = setTimeout(done, 300);
                if (runSig) {
                    if (runSig.aborted) { onAbort(); return; }
                    if (typeof runSig.addEventListener === 'function') runSig.addEventListener('abort', onAbort, { once: true });
                }
                Promise.all(playAttempts).then(done, done);
            });
            throwIfCancelled(runId);
        }

        let maxProgress = 0;
        let anyEnded = false;
        media.forEach(m => {
            if (m.ended) { anyEnded = true; maxProgress = 100; }
            const d = Number(m.duration);
            const c = Number(m.currentTime) || 0;
            if (Number.isFinite(d) && d > 0) {
                const p = Math.min(100, Math.max(0, c / d * 100));
                if (p > maxProgress) maxProgress = p;
            }
        });

        if (anyEnded || maxProgress > 50) {
            status(videoSeeked
                ? '视频进度已直接拉至末尾（' + Math.floor(maxProgress) + '%，站点判定：>50% 即完成）'
                : '媒体播放进度 ' + Math.floor(maxProgress) + '%（站点判定：>50% 即完成）');
            // 给站点自己的完成队列留一点时间，再用同一接口兜底标记；随后才允许推进。
            await sleep(rnd(600, 900), runId);
            throwIfCancelled(runId);
            if (!isRouteStill(route)) {
                stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId);
                return 'stop';
            }
            if (route.catalogId) await apiMarkContentDone(route.bizId, route.catalogId, route.contentId || 0, runId);
            throwIfCancelled(runId);
            return 'done';
        }

        const rate = playbackConfig.rate > 0 ? playbackConfig.rate + 'x' : '跟随站点';
        status('媒体播放中 ' + Math.floor(maxProgress) + '%（>50% 完成）· 倍速 ' + rate
            + (mediaAutoplayBlocked ? ' · 自动播放被拦截，请点一下页面' : ''));
        return 'wait';
    }

    // 自动刷课跳过非习题项的判定。开启“自动刷课播放音视频”后，媒体类型不再直接标记完成。
    function shouldSkipTarget(type) {
        if (type === undefined || type === null) return false;
        const n = Number(type);
        if (n === 14) return false;                                   // 习题项必须进入
        if (playbackConfig.autoPlayMedia && AUTO_MEDIA_TYPES.has(n)) return false; // 媒体项真实播放
        return true;
    }

    // ============================================================================
    // 9b. 运行环境自检（装错版本的友好提示）
    // ============================================================================
    //
    // 站点是双轨的：/legacy/ 是 Angular 旧站，/course_center/reader/ 才是本脚本适配的新版。
    // 平台按账号属性分流（uc.izhixue.cn 返回 type=3 的账号会被送往旧站）。
    // 装错版本时脚本不会报错、也不会做任何事 —— 所以在面板上明确说明，避免用户困惑。
    function detectEnvironment() {
        const path = location.pathname;
        if (/^\/legacy\//.test(path) || path.indexOf('/legacy') === 0) {
            return {
                kind: 'legacy',
                msg: '检测到旧站（/legacy/）——本版 v' + SCRIPT_VERSION +
                     ' 只适配新版。旧站请改用 v1.1.2。'
            };
        }
        if (/\/course_center\/reader\//i.test(path)) {
            return { kind: 'reader', msg: '新版阅读器 —— 环境正常' };
        }
        if (/\/course_center\//.test(path)) {
            return { kind: 'course_center', msg: '课程中心 —— 请进入具体教材/课程章节' };
        }
        return { kind: 'other', msg: '非教材页面' };
    }

    // ============================================================================
    // 10. 成绩查询（新站接口）
    // ============================================================================

    // 新站成绩接口。
    //
    // 【实测】教师视角的 /course/{id}/class/base/info 对学生账号返回
    //   403 您没有该操作权限
    // 因此课程名/班级名不能从那里取。有权限的是学生视角的 /student/course/{id}/detail
    // （含 title、courseClassName、teacherName、learnMode、errorNumShow）。
    async function fetchScore() {
        const r = parseReaderRoute();
        if (!r) return null;
        const courseId = r.contentType === CT.STUDENT_COURSE ? r.bizId : null;
        if (!courseId) return { unsupported: true };

        const overview = await api('/course/' + courseId + '/study/situation/overview', { params: {} });
        if (!overview || overview.code !== 200) {
            return { error: overview && overview.message ? overview.message : '查询失败' };
        }
        // 下面两个接口失败不影响主流程，能取到就展示
        const detail = await api('/student/course/' + courseId + '/detail', { params: {} });
        const units = await api('/course/' + courseId + '/study/situation/unit/list', { params: {} });
        return {
            courseId: courseId,
            overview: overview.data,
            detail: detail && detail.code === 200 ? detail.data : null,
            units: units && units.code === 200 ? units.data : null
        };
    }

    // 秒 → 中文可读时长
    function formatDuration(sec) {
        const n = Number(sec);
        if (!Number.isFinite(n) || n <= 0) return '—';
        const h = Math.floor(n / 3600);
        const m = Math.floor((n % 3600) / 60);
        const s = Math.floor(n % 60);
        if (h > 0) return h + '小时' + (m > 0 ? m + '分' : '');
        if (m > 0) return m + '分' + (s > 0 ? s + '秒' : '');
        return s + '秒';
    }

    // 排名 → "第 9 / 39 名"；缺分母时只显示名次
    function formatRank(rank, total) {
        const r = Number(rank), t = Number(total);
        if (!Number.isFinite(r)) return '—';
        return Number.isFinite(t) && t > 0 ? r + '/' + t : String(r);
    }

    // 成绩面板。字段到中文的映射见 README「查成绩」一节。
    function formatScore(d) {
        if (!d) return '查询失败（需在课程阅读器页面且已登录）';
        if (d.unsupported) return '成绩查询仅支持「学生课程」，当前为教材页面';
        if (d.error) return '查询失败：' + d.error;

        const o = d.overview || {};
        const det = d.detail || {};
        const total = Number(o.classNum || o.courseNum) || 0;

        const lines = [];

        // —— 课程信息 ——
        const title = det.title || det.parentTitle || '';
        const cls = det.courseClassName ? ' · ' + det.courseClassName : '';
        if (title) lines.push('课程：' + title + cls);
        if (det.teacherName) lines.push('教师：' + det.teacherName);

        // —— 学习模式（决定成绩取值，直接影响策略）——
        const modeMap = { 1: '自由模式（成绩记末次）', 2: '闯关模式（成绩记最高）' };
        if (det.learnMode !== undefined && det.learnMode !== null) {
            lines.push('学习模式：' + (modeMap[Number(det.learnMode)] || ('未知(' + det.learnMode + ')')));
        }
        if (det.errorNumShow !== undefined) {
            lines.push('答错 ' + det.errorNumShow + ' 次后显示答案');
        }

        // —— 三项核心指标 ——
        lines.push('');
        const sc = o.score === '' || o.score === null || o.score === undefined ? '—' : o.score;
        lines.push('学习成绩：' + sc + '　　班级排名 ' + formatRank(o.courseScoreCourseRank, total));
        lines.push('学习进度：' + (o.progress === undefined ? '—' : o.progress + '%')
            + '　　班级排名 ' + formatRank(o.courseProgressCourseRank, total));
        lines.push('学习时长：' + formatDuration(o.duration)
            + '　　班级排名 ' + formatRank(o.courseStudyUseTimeCourseRank, total));

        // —— 单元明细（只展示一层，够定位问题单元）——
        const unitList = Array.isArray(d.units) ? d.units : [];
        if (unitList.length) {
            lines.push('');
            lines.push('各单元：');
            unitList.slice(0, 20).forEach(u => {
                const s = u.score === '' || u.score === null || u.score === undefined ? '—' : u.score;
                const p = u.progress === undefined || u.progress === null ? '—' : u.progress + '%';
                lines.push('  ' + String(u.title || ('单元' + u.id)).slice(0, 28)
                    + '　成绩 ' + s + '　进度 ' + p + '　时长 ' + formatDuration(u.duration));
            });
        }

        return lines.join('\n');
    }

    // ============================================================================
    // 12bis. 自动连续刷课（跨节推进）
    // ============================================================================
    //
    // 【为什么需要】原先「开始刷课」只在阅读器页面内工作：从目录页点它，parseReaderRoute()
    // 返回 null，只闪一行提示就退出 —— 用户看到的就是「点了完全没反应」。
    // 而且一节处理完就停住，不会自动去下一节。本模块补上「像旧站那样，进了课程就能
    // 从进度不足处自动往下刷」的能力。
    //
    // 【机制】状态存 sessionStorage（每标签页/窗口独立），因为跨节推进靠 location.href 导航，
    // 页面会整页重载、脚本重新注入 —— 必须靠持久化状态恢复「正在自动刷」这件事。
    // v2.4.0 起改用 sessionStorage：同一浏览器开多个标签页/窗口时，各自维护自己的
    // done 集合与起始锚点，互不覆盖，从而支持“浏览器多开播放”。
    //
    // 【遍历单位是 contentId 而非 catalogId】实测一个 catalog 下挂着多个内容项：
    //   catalog 13053 → contentId 23882(type4) / 23883(type14) / 23884(type6)
    // 所以要先按 catalog 的进度找到「未完成的叶子」，再取它的内容列表逐个处理。

    const AUTO_RUN_KEY = 'tsh_auto_run';
    const IGNORE_PROGRESS_KEY = 'tsh_ignore_progress';

    function getAutoRunStore() {
        try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
        } catch (e) {}
        try { return localStorage; } catch (e) { return null; }
    }

    function getIgnoreProgress() {
        try {
            const s = localStorage.getItem(IGNORE_PROGRESS_KEY);
            return s === null ? true : s === '1';
        } catch (e) { return true; }
    }

    function setIgnoreProgress(v) {
        try { localStorage.setItem(IGNORE_PROGRESS_KEY, v ? '1' : '0'); } catch (e) {}
    }

    function getAutoRun() {
        try {
            const store = getAutoRunStore();
            const s = store ? store.getItem(AUTO_RUN_KEY) : null;
            return s ? JSON.parse(s) : null;
        } catch (e) { return null; }
    }

    function setAutoRun(v, runId) {
        // 只有当前有效任务（或外部无 runId 调用）才允许写入持久化运行状态，防止旧任务在 stopRun 后复活
        if (runId && isRunCancelled(runId)) return false;
        try {
            const store = getAutoRunStore();
            if (!store) return false;
            if (v) store.setItem(AUTO_RUN_KEY, JSON.stringify(v));
            else store.removeItem(AUTO_RUN_KEY);
            return true;
        } catch (e) { return false; }
    }

    // 当前页面对应的 bizId（课程 id）。
    //
    // 【实测的 URL 形态】
    //   阅读器  /course_center/reader/student_course/{bizId}?catalogId=…&contentId=…
    //   课程内页 /course_center/my_course/{courseId}/manage/1
    //   课程列表 /course_center/my_course          ← 这里**拿不到** id，URL 与 DOM 都没有，
    //                                              Vue 用编程式路由且不把数据挂到 DOM
    // 所以列表页要靠 /student/school/course 接口拿课程清单。
    function currentCourseId() {
        const r = parseReaderRoute();
        if (r && r.contentType === CT.STUDENT_COURSE) return r.bizId;
        const m = location.pathname.match(/\/course_center\/[a-z_]+\/(\d{15,})/i);
        if (m) return m[1];
        const q = new URLSearchParams(location.search).get('courseId');
        return q || null;
    }

    // 取当前账号的课程清单（含 courseId 与课程名）
    async function fetchMyCourses() {
        const r = await api('/student/school/course', { params: {} });
        if (!r || r.code !== 200) return [];
        const d = r.data;
        const arr = Array.isArray(d) ? d : (d && (d.records || d.list)) || [];
        return arr.filter(x => x && x.id).map(x => ({
            id: String(x.id),
            name: x.title || x.courseName || ('课程 ' + x.id)
        }));
    }

    // 解析出要操作的课程：优先用面板里选中的，其次页面上下文，最后课程清单
    async function resolveCourseId() {
        const picked = ($1('#b6-course') && $1('#b6-course').value) || '';
        if (picked) return picked;
        const ctx = currentCourseId();
        if (ctx) return ctx;
        const list = await fetchMyCourses();
        if (list.length === 1) return list[0].id;
        if (list.length > 1) {
            status('检测到 ' + list.length + ' 门课程，请在面板「课程」下拉中选择');
            fillCourseSelect(list);
            return null;
        }
        return null;
    }

    // 填充课程下拉
    function fillCourseSelect(list) {
        const sel = $1('#b6-course');
        if (!sel || !list || !list.length) return;
        const cur = sel.value;
        sel.textContent = '';
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '（自动）';
        sel.appendChild(blank);
        list.forEach(c => {
            const o = document.createElement('option');
            o.value = c.id;
            o.textContent = String(c.name).slice(0, 20);
            sel.appendChild(o);
        });
        if (cur) sel.value = cur;
        sel.style.display = '';
    }

    // 找到下一个待处理的内容项：返回 { catalogId, contentId }，全部完成则返回 null
    // ignoreProgress=true 时无视目录 progress=100 过滤，仅按 doneSet 跳过本轮已处理项
    // anchor={ catalogId, contentId } 指定起始位置，只向后遍历，避免从中间启动时跳回开头
    async function findNextTarget(courseId, doneSet, ignoreProgress, anchor, runId) {
        throwIfCancelled(runId);
        const cat = await api('/course/' + courseId + '/catalog/list/with/progress', {
            params: { user_id: 0, type: 0 },
            runId
        });
        throwIfCancelled(runId);
        if (!cat || cat.code !== 200) return { error: cat && cat.message ? cat.message : '目录获取失败' };

        // 扁平化出「叶子节点」，保持目录顺序；同时记录每个节点（含父节点）对应的首个叶子下标与末端叶子下标
        const leaves = [];
        const nodeRange = new Map();
        const walk = (arr) => {
            (arr || []).forEach(n => {
                if (!n) return;
                const start = leaves.length;
                const kids = n.children || [];
                if (kids.length) walk(kids);
                else leaves.push(n);
                const end = leaves.length;
                if (end > start) {
                    if (n.id !== undefined && n.id !== null) nodeRange.set(String(n.id), { start, end });
                    if (n.catalogId !== undefined && n.catalogId !== null) nodeRange.set(String(n.catalogId), { start, end });
                }
            });
        };
        walk(cat.data || []);

        let ordered = leaves;
        let anchorRangeEnd = -1;
        const anchorCat = anchor && anchor.catalogId ? String(anchor.catalogId) : null;
        const anchorContent = anchor && anchor.contentId ? String(anchor.contentId) : null;
        if (anchorCat && nodeRange.has(anchorCat)) {
            const rg = nodeRange.get(anchorCat);
            ordered = leaves.slice(rg.start);
            anchorRangeEnd = rg.end - rg.start;
        } else if (anchorCat) {
            log('未在目录树中找到起始 catalogId，改为全树按 contentId 定位', anchorCat);
        }

        const targets = ignoreProgress
            ? ordered
            : ordered.filter(n => {
                const p = Number(n.progress);
                return !Number.isFinite(p) || p < 100;      // 无进度字段也视为未完成
            });
        if (!targets.length) return null;                   // 无待处理目录

        // 若指定了 anchorContent：在起始目录（含其子叶子）内跳过 anchorContent 及之前的项；
        // 防止 URL 的 catalogId 是父节点（如 Unit 1）时误从该单元第一项开始。
        let needPassContent = !!anchorContent;
        const anchorLeafSet = new Set(
            anchorRangeEnd > 0 ? ordered.slice(0, anchorRangeEnd).map(n => String(n.id)) : []
        );

        // 逐个目标目录找它的内容项，跳过已处理过的 contentId
        for (let i = 0; i < targets.length; i++) {
            throwIfCancelled(runId);
            const node = targets[i];
            if (isRateLimited()) return { error: '触发限流冷却中' };
            if (needPassContent && i > 0 && i % 10 === 0) {
                status('正在定位当前节位置（已扫描 ' + i + '/' + targets.length + '）...');
            }
            // 一旦离开起始父节点的子树范围，不再因未命中 anchorContent 而跳过后续单元
            if (needPassContent && anchorLeafSet.size > 0 && !anchorLeafSet.has(String(node.id))) {
                needPassContent = false;
            }
            const c = await apiGetContent(courseId, node.id, CT.STUDENT_COURSE, runId);
            throwIfCancelled(runId);
            if (!c || c.code !== 200) continue;
            let list = Array.isArray(c.data) ? c.data : (c.data && c.data.list) || [];
            if (needPassContent) {
                const ci = list.findIndex(x => x && String(x.id) === anchorContent);
                if (ci >= 0) {
                    needPassContent = false;
                    list = list.slice(ci + 1);
                } else {
                    // 若起始目录是单个叶子但其中已不含 anchorContent（例如用户手动翻页后 URL 未更新），
                    // 仅在处于多叶子父节点范围内或未命中 anchorCat 时继续跳过前序叶子
                    if (anchorLeafSet.size !== 1) continue;
                    needPassContent = false;
                }
            }
            const next = list.find(x => x && x.id && !doneSet.has(String(x.id)));
            if (next) return { catalogId: node.id, contentId: next.id, title: node.title || '', type: next.type };
            await sleep(rnd(100, 200), runId);
        }
        return null;
    }

    // 跳到某个内容项的阅读器页（保留当前路由的 student_course / public_course 段）
    function gotoContent(courseId, catalogId, contentId, runId) {
        throwIfCancelled(runId);
        const r = parseReaderRoute();
        const seg = (r && r.type) ? r.type : 'student_course';
        const url = location.origin + '/course_center/reader/' + seg + '/' + courseId
            + '?catalogId=' + catalogId + '&contentId=' + contentId;
        location.href = url;
    }

    // 处理完当前节后推进到下一节；由 doOneRound 尾部调用
    async function autoAdvance(_depth, runId) {
        throwIfCancelled(runId);
        const depth = _depth || 0;
        const st = getAutoRun();
        if (!st || !st.active) return false;
        const courseId = st.courseId || currentCourseId();
        if (!courseId) { stopRun('自动刷课：无法确定课程，已停止', runId); return false; }

        const r = parseReaderRoute();
        if (r && r.contentId) st.done = Array.from(new Set((st.done || []).concat([String(r.contentId)])));
        st.courseId = courseId;
        throwIfCancelled(runId);
        setAutoRun(st, runId);

        const doneSet = new Set((st.done || []).map(String));
        const ignoreProgress = st.ignoreProgress !== undefined ? !!st.ignoreProgress : getIgnoreProgress();
        const anchor = (st.startCatalogId || st.startContentId) ? { catalogId: st.startCatalogId, contentId: st.startContentId } : null;
        const next = await findNextTarget(courseId, doneSet, ignoreProgress, anchor, runId);
        throwIfCancelled(runId);
        if (!running || !(getAutoRun() || {}).active) return false;

        if (next && next.error) { stopRun('自动刷课：' + next.error + '，已停止', runId); return false; }
        if (!next) {
            status('★ 自动刷课完成：该课程已无未完成内容（共处理 ' + doneSet.size + ' 项）');
            stopRun('全部完成', runId);
            return false;
        }
        const targetKey = next.catalogId + ':' + next.contentId;
        if (st.lastTarget === targetKey || String(next.contentId) === String(r && r.contentId)) {
            st.stuck = (st.stuck || 0) + 1;
            if (next.contentId) st.done = Array.from(new Set((st.done || []).concat([String(next.contentId)])));
            if (next.catalogId) st.startCatalogId = next.catalogId;
            if (next.contentId) st.startContentId = next.contentId;
            setAutoRun(st, runId);
            log('跳转目标未生效，跳过该项', { targetKey, current: r && r.contentId, stuck: st.stuck });
            if (st.stuck >= 5) { stopRun('自动刷课：连续多次未见推进，已停止', runId); return false; }
            status('目标 ' + next.contentId + ' 跳转未生效，已跳过并查找下一项...');
            return autoAdvance(depth + 1, runId);
        }
        // 非习题项：文本/图片/附件等仍直接调接口标为完成并跳过；
        // 但开启“自动刷课播放音视频”后，音视频类型（Audio/Video/AudioPage/VideoPage）
        // 不再跳过，而是进入阅读器真实播放，按站点 >50% 判定完成后由 doOneRound 推进。
        if (shouldSkipTarget(next.type) && depth < 30) {
            if (next.catalogId) await apiMarkContentDone(courseId, next.catalogId, next.contentId, runId);
            throwIfCancelled(runId);
            if (!(getAutoRun() || {}).active) return false;
            st.done = Array.from(new Set((st.done || []).concat([String(next.contentId)])));
            st.startCatalogId = next.catalogId;
            st.startContentId = next.contentId || null;
            st.currentContentId = null;
            st.currentType = null;
            setAutoRun(st, runId);
            log('跳过非习题项（免整页刷新）', { catalogId: next.catalogId, contentId: next.contentId, type: next.type });
            await sleep(rnd(120, 220), runId);
            if (!running || !(getAutoRun() || {}).active) return false;
            return autoAdvance(depth + 1, runId);
        }
        st.stuck = 0;
        st.lastTarget = targetKey;
        st.startCatalogId = next.catalogId;
        st.startContentId = next.contentId || null;
        throwIfCancelled(runId);
        // 记录本次跳转目标，下一页面据此识别“这是媒体项，需要真实播放”
        st.currentContentId = next.contentId;
        st.currentType = next.type;
        setAutoRun(st, runId);
        log('autoAdvance 跳转', { from: r && r.contentId, to: targetKey, title: next.title });
        status('自动刷课 → 下一节：' + String(next.title).slice(0, 18)
            + '（已处理 ' + doneSet.size + ' 项，剩余待刷）');
        await sleep(rnd(600, 1000), runId);
        if (!running || !(getAutoRun() || {}).active) return false;
        gotoContent(courseId, next.catalogId, next.contentId, runId);
        return true;
    }

    // 启动自动刷课（课程页与阅读器页都可调用）
    async function startAutoRun(runId) {
        throwIfCancelled(runId);
        const courseId = await resolveCourseId();
        throwIfCancelled(runId);
        if (!courseId) {
            status('未能确定课程：请进入课程内页，或在面板「课程」下拉中选择一门');
            return false;
        }
        const ignoreProgress = getIgnoreProgress();
        const st = { active: true, courseId: courseId, done: [], stuck: 0, ignoreProgress: ignoreProgress,
            currentContentId: null, currentType: null };
        // 记录当前起始位置，避免从中间启动时跳回开头（兼容 DOM 激活节点，防 SPA 翻页不改 URL）
        const r = parseReaderRoute();
        const activeChap = $1('.chapter-section.active, .chapter-section.course.active, .chapter-section[data-active="true"]');
        const domCat = activeChap && activeChap.dataset && activeChap.dataset.catalogId ? toSafeId(activeChap.dataset.catalogId) : null;
        const activeItem = $1('.content-item.active, .content-item[data-active="true"]');
        const domContent = activeItem && activeItem.dataset && activeItem.dataset.contentId ? toSafeId(activeItem.dataset.contentId) : null;
        const startCat = domCat || (r && r.catalogId) || null;
        const startContent = domContent || (r && r.contentId) || null;
        if (startContent) st.done.push(String(startContent));
        if (r && r.contentId) st.done = Array.from(new Set(st.done.concat([String(r.contentId)])));
        if (startCat || startContent) { st.startCatalogId = startCat; st.startContentId = startContent; }
        setAutoRun(st, runId);

        if (r) {
            // 已在阅读器：先处理当前节，其尾部会自动推进
            st.currentContentId = r.contentId || null;
            // 从中间章节直接启动时拿不到内容类型；handleMediaContent 会按 DOM 中的媒体元素兜底识别
            st.currentType = null;
            setAutoRun(st, runId);
            status('自动刷课已启动（先处理当前节，再自动往下' + (ignoreProgress ? '·无视完成度' : '') + '）');
            return true;
        }
        // 在课程页：定位到第一项待处理内容
        status(ignoreProgress ? '自动刷课：无视完成度，正在查找首节内容...' : '自动刷课：正在查找进度不足的内容...');
        const next = await findNextTarget(courseId, new Set(), ignoreProgress, null, runId);
        throwIfCancelled(runId);
        if (!(getAutoRun() || {}).active) return false;
        if (next && next.error) { status('自动刷课：' + next.error); setAutoRun(null, runId); return false; }
        if (!next) { status('★ 该课程已无未完成内容'); setAutoRun(null, runId); return false; }
        status('自动刷课 → 首节：' + String(next.title).slice(0, 18));
        await sleep(rnd(400, 700), runId);
        if (!(getAutoRun() || {}).active) return false;
        const latest = getAutoRun() || st;
        latest.currentContentId = next.contentId;
        latest.currentType = next.type;
        setAutoRun(latest, runId);
        throwIfCancelled(runId);
        gotoContent(courseId, next.catalogId, next.contentId, runId);
        return 'navigated';
    }
    //
    // 设计要点（来自 issue #2 的实测反馈）：
    //   1. 统计前先等渲染稳定 —— 首轮自检曾只数到 2 个题卡，实际有 17 个；
    //      若照首轮结果推进，只会处理 2/17 的内容。
    //   2. 输出「DOM 快照规模」作为可信度依据，让读者能判断这次统计是否可靠。
    //   3. 探针区分「类名不存在」与「元素存在但类名不同」——
    //      按语义宽匹配一次，把命中元素的 class 打印出来。
    //   4. 题卡不只列前 5 条，另给题型分布汇总。

    // 等待内容渲染稳定：连续两次采样题卡数不再增长，或超时
    async function waitForStableRender(maxMs, runId) {
        throwIfCancelled(runId);
        const deadline = Date.now() + (maxMs || 6000);
        let prev = -1, stable = 0;
        while (Date.now() < deadline) {
            throwIfCancelled(runId);
            const n = $(SEL.exerciseItem).length;
            if (n > 0 && n === prev) {
                stable++;
                if (stable >= 2) return { stable: true, items: n, waited: true };
            } else {
                stable = 0;
            }
            prev = n;
            await sleep(400, runId);
        }
        return { stable: false, items: $(SEL.exerciseItem).length, waited: true };
    }

    // 取某选择器命中元素的 class 摘要（最多 6 个不同值）
    function classSummary(sel, limit) {
        const els = $(sel);
        if (!els.length) return null;
        const set = new Set();
        els.forEach(el => {
            const c = (el.className || '').toString().trim();
            if (c) set.add(c.length > 60 ? c.slice(0, 60) + '…' : c);
        });
        return Array.from(set).slice(0, limit || 6);
    }

    async function selfCheck(opts) {
        const maskIds = !!(opts && opts.maskIds);
        const out = [];
        const route = parseReaderRoute();
        const displayPath = maskIds
            ? location.pathname
                .replace(/\/reader\/([^/]+)\/\d+/i, '/reader/$1/{bizId}')
                .replace(/\/my_course\/\d+/i, '/my_course/{courseId}')
            : location.pathname;
        const displaySearch = maskIds
            ? (location.search || '').replace(/([?&](?:catalogId|contentId|courseId|bizId|userId)=)\d+/gi, '$1{id}')
            : (location.search || '');
        const displayRoute = (route && maskIds)
            ? Object.assign({}, route, {
                bizId: route.bizId ? '{bizId}' : route.bizId,
                catalogId: route.catalogId != null ? '{catalogId}' : route.catalogId,
                contentId: route.contentId != null ? '{contentId}' : route.contentId
            })
            : route;

        out.push('== 环境 ==');
        out.push('URL: ' + displayPath + displaySearch);
        out.push('脚本版本: v' + SCRIPT_VERSION + '（' + detectEnvironment().kind + ' 引擎）');
        out.push('');

        out.push('== 路由 ==');
        out.push(displayRoute ? JSON.stringify(displayRoute) : '未匹配阅读器路由：' + displayPath);
        out.push('');

        // 判分策略 —— 决定反复提交的后果，是作答策略的前提
        out.push('== 课程判分策略 ==');
        if (route) {
            const p = await loadCoursePolicy(true);
            const st = strategyOf(p);
            if (p && p.loaded) {
                out.push('学习模式: ' + st.mode + '（learnMode=' + p.learnMode + '）');
                out.push('成绩取值: 记' + st.gradeBy + '答题结果');
                out.push('反复提交: ' + (st.retrySafe ? '安全（记最高，不会拉低成绩）' : '有风险（记末次，错误提交会成为最终成绩）'));
                out.push('显示答案: freeShowAnswer=' + p.freeShowAnswer + ' passShowAnswer=' + p.passShowAnswer);
                out.push('答案下发阈值 errorNumShow: ' + p.errorNumShow + '（答错达该次数后服务端下发标准答案）');
                out.push('计入成绩 caculateToGrade: ' + p.caculateToGrade + '；学习时长限制 learnTimeLimit: ' + p.learnTimeLimit);
                out.push('说明: ' + st.note);
            } else {
                out.push('读取失败：' + ((p && p.error) || '未知') + '（将按最保守策略执行，不做试错提交）');
            }
        } else {
            out.push('跳过（非阅读器页面）');
        }
        out.push('');
        out.push('== 令牌 ==');
        out.push('localStorage.' + TOKEN_KEY + '：' + (getToken() ? '存在（' + getToken().length + ' 字符）' : '缺失'));
        out.push('');

        // ---- 渲染稳定性（issue #2 第 3 条）----
        out.push('== 渲染稳定性 ==');
        const before = $(SEL.exerciseItem).length;
        const stab = await waitForStableRender(6000);
        const after = $(SEL.exerciseItem).length;
        out.push('题卡数：初次 ' + before + ' → 稳定后 ' + after +
            (stab.stable ? '（已稳定）' : '（超时未稳定，结果可能偏少）'));
        if (after > before) {
            out.push('注意：初次统计偏少 ' + (after - before) + ' 个，已采用稳定后的数值');
        }
        out.push('');

        out.push('== DOM 探针 ==');
        for (const [name, sel] of Object.entries(SEL)) {
            const n = $(sel).length;
            let line = sel + ' → ' + n + (n ? ' 命中' : ' 未命中');
            if (!n) {
                // 未命中时尝试宽匹配，区分「不存在」与「类名不同」
                const kw = sel.replace(/^\./, '').split('-')[0];
                if (kw && kw.length >= 3) {
                    const loose = classSummary('[class*="' + kw + '"]', 4);
                    if (loose && loose.length) line += '  ⚠ 宽匹配 [class*="' + kw + '"] 命中：' + loose.join(' | ');
                }
            }
            out.push(line);
        }
        out.push('');
        out.push('== 语义宽匹配（校准类名用）==');
        for (const kw of ['fill', 'blank', 'option', 'answer', 'pagination', 'choice', 'contenteditable']) {
            const sel = kw === 'contenteditable' ? '[contenteditable]' : '[class*="' + kw + '"]';
            const n = $(sel).length;
            out.push('  ' + sel + ' → ' + n + (n ? ('  ' + (classSummary(sel, 3) || []).join(' | ')) : ''));
        }
        out.push('');

        // ---- 题卡 + 题型分布（issue #2 第 4 条）----
        const items = getExerciseItems();
        out.push('== 题卡 == 共 ' + items.length + ' 个');
        const dist = {};
        const details = [];
        items.forEach((el, i) => {
            const t = detectType(el) || '未知';
            dist[t] = (dist[t] || 0) + 1;
            if (i < 8) {
                details.push('  #' + i + ' 推断题型=' + t +
                    ' 选项数=' + getOptions(el).length +
                    ' 填空数=' + $('.zty-exercise-item-fill-blank-do', el).length +
                    ' contenteditable=' + $('[contenteditable="true"]', el).length);
            }
        });
        if (details.length) out.push(details.join('\n'));
        if (items.length > details.length) {
            out.push('  …（仅列前 ' + details.length + ' 条，其余见下方分布）');
        }
        out.push('  题型分布：' + (Object.keys(dist).length
            ? Object.entries(dist).map(([k, v]) => k + ' ×' + v).join(' / ')
            : '（无）'));
        out.push('');

        // ---- 按钮 ----
        out.push('== 按钮 ==');
        const sub = findSubmitButton(), ret = findRetryButton();
        out.push('Submit 按钮：' + (sub ? '存在' + (sub.disabled ? '（禁用）' : '') : '未找到'));
        out.push('Retry 按钮：' + (ret ? '存在' : '未找到'));

        // 分页按钮的渲染条件（已从产物证实）：
        //   分页栏位于 div.preview-navbar 内，且受「预览模式 && 总页数>0」控制。
        //   流式滚动模式（readMode==='stream'）下不渲染分页栏，此时 0 命中是正常的，
        //   并非类名错误。故一并打印导航栏状态以便区分。
        const hasNavbar = !!$1('.preview-navbar');
        out.push('分页按钮(' + SEL.paginationBtn + ')：' + $(SEL.paginationBtn).length + ' 个');
        out.push('分页计数(' + SEL.paginationWrap + ')：' + $(SEL.paginationWrap).length + ' 个');
        out.push('分页栏容器(.preview-navbar)：' + (hasNavbar ? '存在' : '不存在'));
        if (!$(SEL.paginationBtn).length) {
            out.push('  → 说明：分页栏仅在「预览模式 + 总页数>0」时渲染；' +
                (hasNavbar ? '当前有导航栏但无分页按钮，可能非分页模式' : '当前无导航栏，可能为流式滚动模式') +
                '。这不代表类名错误。');
        }
        const pc = paginationCounter();
        out.push('分页计数文本：' + (pc ? pc : '（未读到）'));
        const pgLoose = classSummary('[class*="pagination"]', 5);
        if (pgLoose) out.push('  宽匹配 [class*="pagination"] 命中：' + pgLoose.join(' | '));
        out.push('');

        // ---- 取题接口（脱敏：只报字段名与长度，不报答案内容）----
        if (route && route.contentId) {
            out.push('== 取题接口 ==');
            const data = await loadCurrentExercise();
            if (data) {
                out.push('questionVOList: ' + (data.questionVOList || []).length + ' 题');
                out.push('answerCount: ' + data.answerCount);
                out.push('questionAnswerItemVOList: ' + (data.questionAnswerItemVOList || []).length + ' 条');
                const first = (data.questionVOList || [])[0];
                if (first) out.push('首题字段：' + Object.keys(first).join(', '));
                out.push('首题 type=' + (first && first.type) + ' obSub=' + (first && first.obSub));
                const firstAns = (data.questionAnswerItemVOList || [])[0];
                if (firstAns) {
                    // 只报字段名与类型/长度，不回显答案内容（自检输出会贴到公开 issue）
                    const desc = Object.keys(firstAns).map(k => {
                        const v = firstAns[k];
                        if (v === null || v === undefined) return k + '=null';
                        if (Array.isArray(v)) return k + '=[array×' + v.length + ']';
                        if (typeof v === 'object') return k + '={obj}';
                        return k + '=(' + typeof v + ', len ' + String(v).length + ')';
                    });
                    out.push('首条答案字段：' + desc.join(', '));
                }
            } else {
                out.push('取题失败');
            }
        } else {
            out.push('== 取题接口 ==');
            out.push('跳过（URL 无 contentId）');
        }
        return out.join('\n');
    }

    // ============================================================================
    // 12. 脚本有效性检测 + GitHub Issue 上报
    // ============================================================================

    const REPORT_KEY = 'tsh_auto_brush_report';
    let reportConfig = { consent: null, consentVersion: '', enabled: false, owner: '', repo: '', token: '', lastReport: 0 };
    function loadReportConfig() {
        try { const s = secretGet(REPORT_KEY); if (s) reportConfig = Object.assign(reportConfig, JSON.parse(s)); } catch (e) {}
    }
    function saveReportConfig() {
        try { secretSet(REPORT_KEY, JSON.stringify(reportConfig)); } catch (e) {}
    }

    // 探针：对照【新站】结构。v2.0.0 起改为新站选择器。
    function checkScriptValidity() {
        if (!/tsinghuaelt\.com/.test(location.hostname)) return true;
        if (document.readyState !== 'complete') return true;
        // 只在阅读器页面判定（其他页面没有这些结构是正常的，不算失效）
        if (!parseReaderRoute()) return true;
        const probes = [SEL.readerRoot, SEL.exercisePreview, SEL.exerciseItem, SEL.paginationBtn, SEL.chapterSection];
        return probes.some(s => $1(s)) === true;
    }

    async function reportIssue(reason, isTest) {
        if (!reportConfig.enabled || !reportConfig.owner || !reportConfig.repo || !reportConfig.token ||
            reportConfig.consent !== true || reportConfig.consentVersion !== '1.0') return false;
        const now = Date.now();
        if (!isTest && now - reportConfig.lastReport < 86400000) return false;

        const title = (isTest ? '[测试报告] ' : '[自动报告] ') + '清华社刷课脚本可能失效 v' + SCRIPT_VERSION;
        const pathMasked = location.pathname
            .replace(/\/reader\/([^/]+)\/\d+/i, '/reader/$1/{bizId}')
            .replace(/\/my_course\/\d+/i, '/my_course/{courseId}');
        const body = [
            '**脚本版本**：v' + SCRIPT_VERSION,
            '**站点**：' + location.origin,
            '**页面**：' + (location.origin + pathMasked).slice(0, 120),
            '**构建版本**：' + ((typeof unsafeWindow !== 'undefined' && unsafeWindow.__BUILD_VERSION__) || window.__BUILD_VERSION__ || '未知'),
            '**时间**：' + new Date().toLocaleString('zh-CN'),
            '**检测**：核心 DOM 探针全未命中（站点可能再次改版）',
            '**原因**：' + (reason || '脚本失效检测触发'),
            '',
            '<details><summary>结构自检</summary>',
            '',
            '```',
            (await selfCheck({ maskIds: true })).slice(0, 3000),
            '```',
            '</details>'
        ].join('\n');

        try {
            const resp = await httpPost(
                'https://api.github.com/repos/' + encodeURIComponent(reportConfig.owner) + '/' + encodeURIComponent(reportConfig.repo) + '/issues',
                {
                    'Authorization': 'Bearer ' + reportConfig.token,
                    'Content-Type': 'application/json',
                    'Accept': 'application/vnd.github+json',
                    'X-GitHub-Api-Version': '2022-11-28'
                },
                JSON.stringify({ title, body }),
                30000
            );
            if (resp.ok) {
                if (!isTest) {
                    reportConfig.lastReport = now;
                    saveReportConfig();
                }
                status(isTest ? '测试 issue 已发送' : '已自动上报 issue（24h 内不再重复）');
                return true;
            }
            status('上报失败（HTTP ' + resp.status + '，检查 token 权限）');
        } catch (e) { status('上报失败（网络）'); }
        return false;
    }

    // ============================================================================
    // 13. 主循环
    // ============================================================================

    let running = false;
    let starting = false;
    let oneBusy = false;
    let oneRunId = 0;
    let timer = null;
    let roundCount = 0;
    let noProgressRounds = 0;
    let invalidRounds = 0;
    let statusEl = null;
    const MAX_ROUNDS = 500;

    async function doOneRound(runId) {
        throwIfCancelled(runId);
        // 限流冷却（站点自身无退避，必须由脚本控制节奏）
        if (isRateLimited()) {
            status('限流冷却中 ' + rateLimitRemainSec() + 's，稍后自动继续');
            return 'wait';
        }
        const route = parseReaderRoute();
        if (!route) {
            if (isCoursePage()) { status('请在课程中打开具体教材/课程章节'); return 'wait'; }
            status('当前不是阅读器页面，请进入教材/课程阅读页');
            return 'wait';
        }
        // 有效性检测（仅阅读器页）
        if (!checkScriptValidity()) {
            invalidRounds++;
            if (invalidRounds >= 10) {
                const reported = await reportIssue('核心 DOM 探针连续 10 轮未命中');
                throwIfCancelled(runId);
                stopRun('脚本可能已失效（站点结构不匹配），' + (reported ? '已自动上报 issue' : '请检查/更新脚本'), runId);
                return 'stop';
            }
            status('页面结构异常（' + invalidRounds + '/10），等待确认...');
        } else {
            invalidRounds = 0;
        }

        roundCount++;
        if (roundCount > MAX_ROUNDS) { stopRun('达到最大轮次保护(' + MAX_ROUNDS + ')，已停止', runId); return 'stop'; }

        // 0) 判分策略 —— 必须在作答之前分清模式
        //
        // 自由模式记「末次」、闯关模式记「最高」，这直接决定反复提交的后果。
        // 读不到策略时按最保守处理（不试错），宁可少做也不冒险改成绩。
        const policy = await loadCoursePolicy(false, runId);
        throwIfCancelled(runId);
        const strat = strategyOf(policy);
        if (!policy || !policy.loaded) {
            status('未能读取课程设置（' + ((policy && policy.error) || '未知') + '），本次按最保守策略执行');
        } else {
            log('判分策略', strat, policy);
        }

        // 1) 取题（含标准答案）
        //
        // 取题前先等题卡渲染稳定（issue #2 实测反馈）：
        // 页面内容异步加载，首轮可能只渲染出 2 个题卡而实际有 17 个。
        // 若按未稳定的快照推进，只会处理其中一小部分内容。
        await waitForStableRender(5000, runId);

        const data = await loadCurrentExercise(runId);
        throwIfCancelled(runId);
        if (!isRouteStill(route)) {
            stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId);
            return 'stop';
        }
        if (!data) {
            noProgressRounds++;
            if (noProgressRounds >= 3) { noProgressRounds = 0; stopRun('连续取题失败，已停止', runId); return 'stop'; }
            return 'wait';
        }

        const questions = data.questionVOList || [];
        if (questions.length) {
            // 语音评测题需真实录音，无法自动作答 —— 明确告知并跳过，避免误判为脚本故障
            const leafQuestions = flattenLeafQuestions(questions);
            const speechCards = getExerciseItems().filter(cardNeedsSpeech);
            const speechQs = leafQuestions.filter(q => isSpeechType(q.type));
            const speechCount = Math.max(speechCards.length, speechQs.length);
            if (speechCount) {
                status('本节含 ' + speechCount + ' 道语音题（需真人录音），无法自动作答，直接跳过');
                log('语音题命中明细', {
                    cardCount: speechCards.length,
                    apiSpeechTypes: speechQs.map(q => q.type),
                    allTypes: leafQuestions.map(q => q.type)
                });
                await sleep(rnd(600, 1000), runId);
                // 标记内容完成并尝试翻页，让用户自行处理语音题
                if (!isRouteStill(route)) { stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId); return 'stop'; }
            if (route.catalogId) await apiMarkContentDone(route.bizId, route.catalogId, route.contentId || 0, runId);
                throwIfCancelled(runId);
                if ((getAutoRun() || {}).active) {
                    noProgressRounds = 0;
                    status('跳过语音题，交由自动刷课推进下一节');
                    return 'done';
                }
                const movedBySpeech = await clickPagination('next', runId);
                throwIfCancelled(runId);
                if (!movedBySpeech) {
                    noProgressRounds++;
                    if (noProgressRounds >= 3) { noProgressRounds = 0; stopRun('遇到语音题且无法翻页，已停止', runId); return 'stop'; }
                    return 'wait';
                } else { noProgressRounds = 0; }
                return 'done';
            }

            // 判定是否已全部作答
            const unanswered = questions.filter(q => !hasUserAnswer(q));
            if (unanswered.length) {
                status('作答中（未答 ' + unanswered.length + '/' + questions.length + '）· '
                    + strat.mode + '（成绩记' + strat.gradeBy + '）');

                // 路径 1：页面下发了答案就直接填。
                // 注意：标准答案只在作答次数达到 errorNumShow 后才由服务端下发，
                // 未必在首次取题时就有（见 DEVELOPMENT §11.3）。
                const r = await fillByAnswerMap(runId);
                log('页面答案填充结果', r);
                await sleep(rnd(300, 600), runId);

                // 路径 2：AI 补答 —— **只针对主观题**。
                //
                // 客观题不需要 AI：轮询就能从服务端拿到权威 standardAnswer，
                // 比 AI 更准（实测同一题 AI 五空全错、轮询得到的全对），且零 token 成本。
                // 主观题才是 AI 唯一必要的场景 —— 服务端对它们不下发答案。
                let left = flattenLeafQuestions(questions).filter(q => !hasUserAnswer(q));
                // 分流优先采用**服务端行为证据**（gradedKindOf），标签只作兜底：
                // 有返回时以 answerStatus 为准，避免站点标签不准导致白调 AI 或白轮询。
                const kindMap = buildAnswerMap(currentResp);
                const subjectiveLeft = left.filter(q => {
                    const kind = gradedKindOf(kindMap.get(toSafeId(q.id)));
                    if (kind === 'subjective') return true;
                    if (kind === 'objective') return false;
                    return isSubjective(q);          // 尚无返回 → 退回 obSub/题型标签
                });
                if (subjectiveLeft.length) {
                    if (aiEnabled()) {
                        status('主观题 ' + subjectiveLeft.length + ' 道（服务端不下发答案），改用 AI 作答');
                        const ai = await fillByAI(subjectiveLeft, runId);
                        log('AI 补答结果', ai);
                        if (ai.failed && ai.failed.length) log('AI 未覆盖的题', ai.failed);
                        await sleep(rnd(400, 800), runId);
                    } else {
                        status('本节含 ' + subjectiveLeft.length + ' 道主观题，服务端不下发答案 —— 需配置 AI 才能作答');
                    }
                    left = flattenLeafQuestions(questions).filter(q => !hasUserAnswer(q));
                }
                const objectivePending = left.filter(q => !isSubjective(q)).length;
                if (objectivePending) {
                    log('客观题 ' + objectivePending + ' 道交由轮询取权威答案（不调用 AI）');
                }

                if (!getExerciseItems().length) { status('未找到题卡元素'); return 'wait'; }

                // 路径 3：试错取答案。
                //
                // 【为什么即便 AI 已填满也要走这一步】AI 的作答只是"当前最优猜测" ——
                // 实测同一道填空题 AI 五个空全判错（rightRate 0），而服务端下发的
                // standardAnswer 才是权威答案。因此**没有官方答案就继续轮询**，
                // 拿到后重填并提交，这才是保证满分的路径。
                //
                // 【机制】服务端在作答次数累计到 errorNumShow 次后，才在
                // questionAnswerItemVOList[].answer 下发标准答案（选择题与填空题均已实测）。
                //
                // 【关于自由模式】成绩记「末次」，理论上有风险；但本流程每一轮都**保留当前最优答案**
                // 只补空白（见 retryUntilAnswer），并最终用服务端答案闭环提交，
                // 因此实际是单调改善：中途中断最多停在当前水平，不会比不试错更差。
                const amap = buildAnswerMap(currentResp);
                const hasOfficialAnswer = leafQuestions.length > 0 && leafQuestions.every(q => {
                    const a = amap.get(toSafeId(q.id));
                    return !!(a && a.answer);
                });
                const threshold = answerRevealThreshold(policy);

                if (!hasOfficialAnswer) {
                    if (!Number.isFinite(threshold)) {
                        status('未能确定答案下发阈值（errorNumShow 缺失），跳过试错，按当前作答提交');
                    } else {
                        if (!strat.retrySafe) {
                            status('【' + strat.mode + '】成绩记' + strat.gradeBy
                                + ' —— 保持当前答案不变，只补空白，拿到服务端答案后闭环覆盖');
                        }
                        status('试错取答案：服务端在答错 ' + threshold + ' 次后下发标准答案');
                        const got = await retryUntilAnswer(route, questions, threshold, runId);
                        throwIfCancelled(runId);
                        if (!isRouteStill(route)) { stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId); return 'stop'; }
                        if (got) { noProgressRounds = 0; return 'done'; }
                        status('试错未取得标准答案，按当前作答提交');
                        left = flattenLeafQuestions((currentResp && currentResp.questionVOList) || questions).filter(q => !hasUserAnswer(q));
                    }
                }

                // 站点前端有硬门禁：未答完提交会被拦下（请完成所有习题后再提交）。
                if (left.length) {
                    if ((getAutoRun() || {}).active) {
                        const leftTypes = Array.from(new Set(left.map(q => q.type || 'unknown'))).join(', ');
                        status('本节 ' + left.length + ' 题无法自动作答（题型：' + leftTypes + '），跳过并继续下一节');
                        return 'done';
                    }
                    stopRun('仍有 ' + left.length + ' 题无法作答，已停止以免空提交。', runId);
                    return 'stop';
                }

                if (!isRouteStill(route)) { stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId); return 'stop'; }
                const subRes = await submitAnswersDetailed(runId, route);
                throwIfCancelled(runId);
                if (!subRes.ok) {
                    if (subRes.status === 'pending_confirm') { stopRun('页面弹出二次确认框，请手动确认后再继续', runId); return 'stop'; }
                    noProgressRounds++;
                    if (noProgressRounds >= 3) { noProgressRounds = 0; stopRun('连续提交未确认成功（' + subRes.status + '），已停止', runId); return 'stop'; }
                    return 'wait';
                }
                noProgressRounds = 0;
                return 'done';
            }
            // 已全部作答：检查答错且已有答案的题（redoList）与答错未下发答案的题（wrongNoAns）
            const doneMap = buildAnswerMap(currentResp);
            const redoList = leafQuestions.filter(q => {
                const a = doneMap.get(toSafeId(q.id));
                if (!a) return false;
                const st = Number(a.status);
                if (st === 1 || st === -1) return false;
                if (!a.answer) return false;
                if (AI_FILL_TYPES.has(q.type) && normalizeFillAnswer(a.answer) === null) return false;
                return true;
            });

            const hasWrongNoAnsBefore = leafQuestions.some(q => {
                const a = doneMap.get(toSafeId(q.id));
                if (!a) return false;
                const st = Number(a.status);
                return (st === 2 || st === 3) && !isSpeechType(q.type) && !a.answer;
            });

            if (redoList.length) {
                status('本节有 ' + redoList.length + ' 题答错且服务端已下发标准答案，重做覆盖');
                // 预先保存本节已有作答（如主观题或已答对客观题），防止点 Retry 后 DOM 清空撞前端门禁
                const redoPreserved = new Map();
                leafQuestions.forEach(q => {
                    if (!q || !hasUserAnswer(q)) return;
                    const raw = (q.doRecord !== undefined && q.doRecord !== null && q.doRecord !== '')
                        ? q.doRecord
                        : (q.overWriteUserAnswer || q.userAnswer || '');
                    if (raw !== '' && raw !== null && raw !== undefined) redoPreserved.set(String(q.id), raw);
                });
                if (await ensureEditableState(runId)) {
                    const rr = await fillByAnswerMap(runId, route);
                    log('重做回填', { filled: rr.filled, total: rr.total });
                    if (rr.filled) {
                        const latestRedoQs = (currentResp && currentResp.questionVOList) || questions;
                        await restoreExistingAnswersToDOM(latestRedoQs, rr.filledIds, redoPreserved, runId);
                        throwIfCancelled(runId);
                        await sleep(rnd(400, 800), runId);
                        if (!isRouteStill(route)) { stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId); return 'stop'; }
                        const redoRes = await submitAnswersDetailed(runId, route);
                        throwIfCancelled(runId);
                        if (!redoRes.ok) {
                            if (redoRes.status === 'pending_confirm') { stopRun('页面弹出二次确认框，请手动确认后再继续', runId); return 'stop'; }
                            noProgressRounds++;
                            if (noProgressRounds >= 3) { noProgressRounds = 0; stopRun('连续重做提交未确认成功（' + redoRes.status + '），已停止', runId); return 'stop'; }
                            return 'wait';
                        }
                        noProgressRounds = 0;
                        if (!hasWrongNoAnsBefore) return 'done';
                        // 同节还有答错未下发答案的题：重新取题后继续走 wrongNoAns 试错
                        await sleep(rnd(1000, 1800), runId);
                        await loadCurrentExercise(runId);
                        throwIfCancelled(runId);
                    } else {
                        status('重做未能填入答案（可能在查看态下无可写元素）');
                    }
                } else {
                    status('无法进入作答态，跳过重做');
                }
            }

            // 先前已答错/部分正确（status=2/3）但尚未下发标准答案（未满 errorNumShow 次）→ 试错取答案
            const latestMap = buildAnswerMap(currentResp);
            const latestLeaves = flattenLeafQuestions((currentResp && currentResp.questionVOList) || questions);
            const wrongNoAns = latestLeaves.filter(q => {
                const a = latestMap.get(toSafeId(q.id));
                if (!a) return false;
                const st = Number(a.status);
                if (st !== 2 && st !== 3) return false;
                if (isSpeechType(q.type)) return false;
                return !a.answer;
            });

            if (wrongNoAns.length) {
                const threshold = answerRevealThreshold(policy);
                if (!Number.isFinite(threshold)) {
                    status('本节有 ' + wrongNoAns.length + ' 题答错但未下发答案，且缺少 errorNumShow，跳过试错');
                } else {
                    status('本节有 ' + wrongNoAns.length + ' 题答错且未下发答案，试错取答案（阈值 ' + threshold + ' 次）');
                    const got = await retryUntilAnswer(route, (currentResp && currentResp.questionVOList) || questions, threshold, runId);
                    throwIfCancelled(runId);
                    if (!isRouteStill(route)) { stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId); return 'stop'; }
                    if (got) {
                        noProgressRounds = 0;
                        return 'done';
                    }
                    status('错题试错未取得标准答案，继续推进');
                }
            }

            status('本节已作答完成（成绩记' + strat.gradeBy + '），推进下一节');
            noProgressRounds = 0;
            if (!isRouteStill(route)) { stopRun('检测到页面章节已切换，已停止操作以防数据错配', runId); return 'stop'; }
            if (route.catalogId) await apiMarkContentDone(route.bizId, route.catalogId, route.contentId || 0, runId);
            throwIfCancelled(runId);
            if ((getAutoRun() || {}).active) return 'done';
            const movedNext = await clickPagination('next', runId);
            throwIfCancelled(runId);
            if (!movedNext) {
                noProgressRounds++;
                if (noProgressRounds >= 3) { noProgressRounds = 0; stopRun('已到最后一页，全部完成', runId); return 'stop'; }
                else status('未检测到下一页（' + noProgressRounds + '/3），等待后重试');
                return 'wait';
            }
            return 'done';
        }

        // 1.5) 媒体内容（无题）：开启“自动刷课播放音视频”时真实播放，按站点 >50% 判定。
        //      未开启 / 不是媒体页时返回 null，继续走原来的“标记完成 + 翻页”逻辑。
        {
            const mediaResult = await handleMediaContent(route, runId);
            throwIfCancelled(runId);
            if (mediaResult === 'stop') return 'stop';
            if (mediaResult === 'wait') { noProgressRounds = 0; return 'wait'; }
            if (mediaResult === 'done') { noProgressRounds = 0; return 'done'; }
        }

        // 2) 无题（阅读类内容）：标记完成 + 翻页
        if (route.catalogId) {
            await apiMarkContentDone(route.bizId, route.catalogId, route.contentId || 0, runId);
            throwIfCancelled(runId);
        }
        if ((getAutoRun() || {}).active) {
            noProgressRounds = 0;
            status('本节无题，交由自动刷课推进下一节');
            return 'done';
        }
        status('翻下一页');
        const moved = await clickPagination('next', runId);
        throwIfCancelled(runId);
        if (!moved) {
            noProgressRounds++;
            if (noProgressRounds >= 3) { noProgressRounds = 0; stopRun('已到最后一页，全部完成', runId); return 'stop'; }
            else status('未检测到下一页（' + noProgressRounds + '/3），等待后重试');
            return 'wait';
        }
        noProgressRounds = 0;
        return 'done';
    }

    async function loop(runId) {
        if (isRunCancelled(runId) || !running) return;
        let res = 'wait';
        try {
            res = await doOneRound(runId);
        } catch (e) {
            if (isCancelError(e) || isRunCancelled(runId)) {
                log('旧任务已取消，静默退出');
                return;
            }
            log('轮次异常', e);
            status('轮次异常：' + (e && e.message ? e.message : e));
            res = 'wait';
        }
        if (isRunCancelled(runId) || !running) return;
        // 仅在当前节真正完成或主动跳过（res === 'done'）时推进下一节；
        // 限流冷却、取题失败、提交失败或异常时绝不标记 done / 跳走。
        if (res === 'done' && (getAutoRun() || {}).active) {
            try {
                const advanced = await autoAdvance(0, runId);
                if (advanced) return;
            } catch (e) {
                if (isCancelError(e) || isRunCancelled(runId)) {
                    log('自动推进已取消，静默退出');
                    return;
                }
                log('推进异常', e);
                status('推进异常：' + (e && e.message ? e.message : e));
            }
        }
        if (!isRunCancelled(runId) && running) {
            timer = setTimeout(() => loop(runId), rnd(6000, 10000));
        }
    }

    function stopRun(msg, runId) {
        // 若由已过期的旧任务调用，禁止它停掉新启动的任务
        if (runId && isRunCancelled(runId)) return;
        running = false;
        if (!runId || oneRunId === runId) { oneRunId = 0; oneBusy = false; }
        cancelActiveRun();
        if (timer) { clearTimeout(timer); timer = null; }
        setAutoRun(null);                        // 停止时一并清掉跨页状态
        const b = $1('#b6-start');
        if (b) b.textContent = '开始刷课';
        if (msg !== null) status(msg || '已停止');
    }

    function status(m) {
        if (statusEl) statusEl.textContent = m;
        try { console.log('[刷课]', m); } catch (e) {}
    }

    // ============================================================================
    // 14. GUI
    // ============================================================================

    function mkUI() {
        if ($1('#b6-root')) return;
        const root = document.createElement('div');
        root.id = 'b6-root';
        const css = document.createElement('style');
        css.textContent = [
            '#b6-root * { box-sizing: border-box; margin: 0; padding: 0; }',
            '#b6-root { font: 13px/1.7 "Microsoft YaHei", system-ui, sans-serif; }',
            '#b6-panel { position: fixed; top: 80px; right: 16px; width: 330px; background: #F4F6F8; border: 1px solid #CBD6E0; border-radius: 10px; box-shadow: 0 6px 20px rgba(43,58,73,.15); z-index: 2147483647; overflow: hidden; }',
            '#b6-hd { display: flex; align-items: center; gap: 8px; padding: 10px 12px; background: #33475C; color: #F0F4F7; cursor: move; user-select: none; }',
            '#b6-hex { width: 22px; height: 22px; flex: 0 0 22px; background: #7C93A8; clip-path: polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); display: flex; align-items: center; justify-content: center; font-size: 9px; font-weight: 700; color: #F4F7FA; }',
            '#b6-hd-title { font-size: 13.5px; font-weight: 600; letter-spacing: 1px; }',
            '#b6-hd-sub { font-size: 9px; opacity: .72; letter-spacing: 2px; }',
            '#b6-x { cursor: pointer; padding: 0 2px; font-size: 14px; color: #9FB4C6; }',
            '#b6-x:hover { color: #fff; }',
            '#b6-set-btn { cursor: pointer; padding: 2px 6px; font-size: 11px; border: 1px solid #7C93A8; border-radius: 4px; color: #D6E3EC; }',
            '#b6-set-btn:hover { background: #46607A; color: #fff; }',
            '#b6-reopen { position: fixed; top: 80px; right: 16px; width: 28px; height: 28px; background: #33475C; color: #F0F4F7; clip-path: polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); display: none; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; cursor: pointer; z-index: 2147483647; }',
            '#b6-bd { padding: 12px; user-select: text; -webkit-user-select: text; }',
            '#b6-status { text-align: center; padding: 8px 10px; margin-bottom: 12px; background: #E8EDF3; border: 1px solid #D5DEE6; border-radius: 6px; font-size: 12px; font-weight: 600; color: #2B3A49; word-break: break-all; }',
            '.b6-group { margin-bottom: 13px; }',
            '.b6-glabel { display: flex; align-items: center; gap: 5px; font-size: 10px; font-weight: 700; letter-spacing: 1.5px; color: #4A6A85; margin-bottom: 7px; text-transform: uppercase; }',
            '.b6-glabel::before { content: ""; width: 6px; height: 6px; background: #7C93A8; clip-path: polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); }',
            '.b6-btn { display: block; width: 100%; padding: 9px; border-radius: 6px; cursor: pointer; font-size: 13px; border: 1px solid; transition: all .15s; }',
            '#b6-start { background: #3D6B99; color: #fff; border-color: #3D6B99; font-weight: 600; margin-bottom: 6px; }',
            '#b6-start:hover { background: #33587E; }',
            '#b6-one, #b6-score, #b6-farm, #b6-check, #b6-open-window { background: #fff; color: #33587E; border-color: #CBD6E0; margin-bottom: 6px; }',
            '#b6-one:hover, #b6-score:hover, #b6-farm:hover, #b6-check:hover, #b6-open-window:hover { background: #E9EEF3; }',
            '#b6-rate { margin-bottom: 6px; }',
            '#b6-out { margin-top: 6px; padding: 8px 9px; background: #F7F9FB; border: 1px dashed #CBD6E0; border-radius: 6px; font: 11px/1.55 Consolas,monospace; white-space: pre-wrap; word-break: break-all; color: #2B3A49; display: none; max-height: 320px; overflow: auto; }',
            '.b6-in { width: 100%; padding: 6px 8px; font-size: 12px; margin-bottom: 5px; border: 1px solid #D5DEE6; border-radius: 4px; background: #fff; color: #2B3A49; }',
            '.b6-label { display: flex; align-items: center; gap: 4px; margin-bottom: 6px; font-size: 12px; color: #33587E; cursor: pointer; }',
            '.b6-sm-btn { padding: 6px; border-radius: 4px; cursor: pointer; font-size: 12px; border: 1px solid #CBD6E0; background: #fff; color: #33587E; }',
            '.b6-sm-btn:hover { background: #E9EEF3; }',
            '.b6-row { display: flex; gap: 4px; }'
        ].join('\n');
        root.appendChild(css);

        const panel = document.createElement('div');
        panel.id = 'b6-panel';
        panel.innerHTML =
            '<div id="b6-hd">' +
            '  <div id="b6-hex">R</div>' +
            '  <div style="flex:1">' +
            '    <div id="b6-hd-title">TSH AUTO STUDY</div>' +
            '    <div id="b6-hd-sub">v' + SCRIPT_VERSION + ' · 新版</div>' +
            '  </div>' +
            '  <div id="b6-set-btn" title="设置">设置</div>' +
            '  <div id="b6-x">&times;</div>' +
            '</div>' +
            '<div id="b6-bd">' +
            '  <div id="b6-status">就绪</div>' +
            '  <div class="b6-group">' +
            '    <div class="b6-glabel">Operation · 执行</div>' +
            '    <button id="b6-start" class="b6-btn">开始刷课</button>' +
            '    <button id="b6-one" class="b6-btn">做一轮</button>' +
            '    <label class="b6-label" style="margin:6px 0 0;font-size:11.5px;color:#4A5F73"><input type="checkbox" id="b6-ignore-progress"> 无视目录完成度（100% 也进入）</label>' +
            '  </div>' +
            '  <div class="b6-group">' +
            '    <div class="b6-glabel">Playback · 播放</div>' +
            '    <select id="b6-rate" class="b6-in" title="媒体倍速">' +
            '      <option value="0">跟随站点倍速</option>' +
            '      <option value="1">1.0x</option>' +
            '      <option value="1.2">1.2x</option>' +
            '      <option value="1.5">1.5x</option>' +
            '      <option value="2">2.0x</option>' +
            '    </select>' +
            '    <label class="b6-label"><input type="checkbox" id="b6-bg-play"> 后台保持播放（切后台/切窗口不暂停）</label>' +
            '    <label class="b6-label"><input type="checkbox" id="b6-media-play"> 自动刷课播放音视频（>50% 完成）</label>' +
            '    <button id="b6-open-window" class="b6-btn">新窗口打开本节（多开）</button>' +
            '    <p style="font-size:10.5px;color:#7A8EA0;margin-top:2px">多开时每个标签页独立运行；自动刷课状态不再互相覆盖。</p>' +
            '  </div>' +
            '  <div class="b6-group">' +
            '    <div class="b6-glabel">Data · 数据</div>' +
            '    <button id="b6-score" class="b6-btn">查成绩</button>' +
            '    <button id="b6-farm" class="b6-btn">时长保活（防空闲熔断）</button>' +
            '    <button id="b6-check" class="b6-btn">结构自检（排错用）</button>' +
            '    <pre id="b6-out"></pre>' +
            '  </div>' +
            '</div>';
        root.appendChild(panel);

        const reopenBtn = document.createElement('div');
        reopenBtn.id = 'b6-reopen';
        reopenBtn.setAttribute('title', '展开面板');
        reopenBtn.textContent = 'R';
        root.appendChild(reopenBtn);

        const sp = document.createElement('div');
        sp.id = 'b6-settings';
        sp.style.cssText = 'position:fixed;top:80px;right:360px;width:330px;background:#F4F6F8;border:1px solid #CBD6E0;border-radius:10px;box-shadow:0 6px 20px rgba(43,58,73,.15);z-index:2147483647;overflow:hidden;display:none';
        sp.innerHTML =
            '<div id="b6-s-hd" style="display:flex;align-items:center;gap:8px;padding:10px 12px;background:#33475C;color:#F0F4F7;cursor:move">' +
            '  <div style="flex:1;font-size:13.5px;font-weight:600;letter-spacing:1px">CONFIG · 设置</div>' +
            '  <div id="b6-s-x" style="cursor:pointer;padding:0 2px;font-size:14px;color:#9FB4C6">&times;</div>' +
            '</div>' +
            '<div style="padding:12px">' +
            '  <div class="b6-glabel">Course · 课程</div>' +
            '  <select id="b6-course" class="b6-in" style="display:none"></select>' +
            '  <p style="font-size:11px;color:#7A8EA0;margin-bottom:6px">留空「自动」即识别当前页面；在课程列表页需在此选定。</p>' +
            '  <div class="b6-glabel">AI · 答题兜底</div>' +
            '  <p style="font-size:11px;color:#7A8EA0;margin-bottom:6px">仅用于主观题（服务端不下发答案的题）。客观题走轮询取权威答案，不调用 AI。</p>' +
            '  <label class="b6-label"><input type="checkbox" id="b6-ai-en"> 启用 AI 补答</label>' +
            '  <input id="b6-ai-url" class="b6-in" placeholder="API Base URL（OpenAI 兼容）">' +
            '  <input id="b6-ai-key" class="b6-in" type="password" placeholder="API Key">' +
            '  <input id="b6-ai-model" class="b6-in" placeholder="模型名">' +
            '  <button id="b6-ai-save" class="b6-sm-btn" style="width:100%">保存 AI 设置</button>' +
            '  <div class="b6-glabel" style="margin-top:12px">Report · 失效上报</div>' +
            '  <div id="b6-rp-auth" style="display:none">' +
            '    <p style="font-size:12px;color:#7A8EA0;margin-bottom:6px">失效自动上报未授权（默认关闭）。</p>' +
            '    <button id="b6-rp-consent" class="b6-sm-btn" style="width:100%">查看知情同意书并授权</button>' +
            '  </div>' +
            '  <div id="b6-rp-form" style="display:none">' +
            '    <label class="b6-label"><input type="checkbox" id="b6-rp-en"> 失效自动上报 issue</label>' +
            '    <input id="b6-rp-owner" class="b6-in" placeholder="GitHub 用户名">' +
            '    <input id="b6-rp-repo" class="b6-in" placeholder="仓库名">' +
            '    <input id="b6-rp-token" class="b6-in" type="password" placeholder="GitHub Token（Issues: write）">' +
            '    <div class="b6-row">' +
            '      <button id="b6-rp-save" class="b6-sm-btn" style="flex:1">保存设置</button>' +
            '      <button id="b6-rp-test" class="b6-sm-btn" style="flex:1;color:#B3544B">发测试 issue</button>' +
            '    </div>' +
            '  </div>' +
            '</div>';
        root.appendChild(sp);
        document.body.appendChild(root);

        statusEl = $1('#b6-status');
        const out = $1('#b6-out');
        const show = t => { out.textContent = t; out.style.display = 'block'; };

        // 拖动
        const mkDrag = (handle, target) => {
            let dragging = false, dx = 0, dy = 0, px = 0, py = 0;
            handle.addEventListener('pointerdown', e => {
                dragging = true; dx = e.clientX; dy = e.clientY;
                px = target.offsetLeft; py = target.offsetTop; e.preventDefault();
            });
            document.addEventListener('pointermove', e => {
                if (!dragging) return;
                target.style.left = (px + e.clientX - dx) + 'px';
                target.style.top = (py + e.clientY - dy) + 'px';
                target.style.right = 'auto';
            });
            document.addEventListener('pointerup', () => { dragging = false; });
        };
        mkDrag($1('#b6-hd'), panel);
        mkDrag($1('#b6-s-hd'), sp);

        $1('#b6-start').addEventListener('click', async () => {
            const b = $1('#b6-start');
            if (running || (getAutoRun() || {}).active) { starting = false; stopRun('已停止'); return; }
            if (starting || oneBusy) { status('单轮任务执行中，请先停止或等待完成'); return; }
            starting = true;
            const { id: runId } = beginRun();
            running = true; roundCount = 0; noProgressRounds = 0; invalidRounds = 0;
            b.textContent = '停止';
            try {
                const ok = await startAutoRun(runId);
                if (isRunCancelled(runId) || !running) return;
                if (!ok) { stopRun(null, runId); return; }
                if (ok === 'navigated') { status('正在跳转到首节...'); return; }
                status('运行中（自动连续刷课）');
                loop(runId);
            } catch (e) {
                if (!isCancelError(e) && !isRunCancelled(runId)) {
                    log('启动异常', e);
                    stopRun('启动异常：' + (e && e.message ? e.message : e), runId);
                }
            } finally {
                starting = false;
            }
        });
        const igEl = $1('#b6-ignore-progress');
        if (igEl) {
            igEl.checked = getIgnoreProgress();
            igEl.addEventListener('change', () => {
                setIgnoreProgress(igEl.checked);
                status(igEl.checked ? '已开启：无视目录完成度（100% 也进入）' : '已关闭：仅刷未完成目录');
            });
        }
        const rateEl = $1('#b6-rate');
        if (rateEl) {
            rateEl.value = String(playbackConfig.rate);
            rateEl.addEventListener('change', () => {
                setPlaybackConfig({ rate: Number(rateEl.value) });
                const r = playbackConfig.rate;
                status('媒体倍速：' + (r > 0 ? r + 'x（已应用到当前音视频）' : '跟随站点'));
            });
        }
        const bgPlayEl = $1('#b6-bg-play');
        if (bgPlayEl) {
            bgPlayEl.checked = playbackConfig.background !== false;
            bgPlayEl.addEventListener('change', () => {
                setPlaybackConfig({ background: bgPlayEl.checked });
                status(bgPlayEl.checked ? '后台播放已开启（切后台/切窗口自动续播）' : '后台播放已关闭');
            });
        }
        const mediaPlayEl = $1('#b6-media-play');
        if (mediaPlayEl) {
            mediaPlayEl.checked = playbackConfig.autoPlayMedia !== false;
            mediaPlayEl.addEventListener('change', () => {
                setPlaybackConfig({ autoPlayMedia: mediaPlayEl.checked });
                status(mediaPlayEl.checked
                    ? '自动刷课将真实播放音视频（按站点 >50% 判定完成）'
                    : '自动刷课仍直接标记非习题项完成（不播放媒体）');
            });
        }
        const openWinEl = $1('#b6-open-window');
        if (openWinEl) {
            openWinEl.addEventListener('click', () => {
                // noopener：新标签页不会继承本标签页的 sessionStorage，多开时自动刷课状态互相独立。
                window.open(location.href, '_blank', 'noopener');
                status('已请求在新窗口/标签打开本节（若未出现请允许弹出窗口）');
            });
        }
        $1('#b6-one').addEventListener('click', async () => {
            if (running || starting) { status('自动刷课运行中，请先停止'); return; }
            if (oneBusy) { oneRunId = 0; oneBusy = false; cancelActiveRun(); status('已取消当前单轮执行'); return; }
            oneBusy = true;
            const { id: runId } = beginRun();
            oneRunId = runId;
            status('执行一轮...');
            try {
                const res = await doOneRound(runId);
                if (!isRunCancelled(runId) && res === 'done') status('本轮完成');
            } catch (e) {
                if (!isCancelError(e) && !isRunCancelled(runId)) {
                    log('单轮异常', e);
                    status('执行异常：' + (e && e.message ? e.message : e));
                }
            } finally {
                if (oneRunId === runId) { oneRunId = 0; oneBusy = false; }
                if (_activeRunId === runId) { _activeRunId = 0; }
            }
        });
        $1('#b6-x').addEventListener('click', () => {
            if (studyTimer) stopStudyFarm();
            panel.style.display = 'none';
            $1('#b6-reopen').style.display = 'flex';
        });
        $1('#b6-reopen').addEventListener('click', () => {
            $1('#b6-reopen').style.display = 'none';
            panel.style.display = 'block';
        });
        $1('#b6-set-btn').addEventListener('click', async () => {
            sp.style.display = sp.style.display === 'none' ? 'block' : 'none';
            // 打开设置时刷新课程下拉（课程列表页拿不到 id，只能从这里选）
            if (sp.style.display === 'block') {
                try {
                    const list = await fetchMyCourses();
                    if (list.length) {
                        fillCourseSelect(list);
                        const sel = $1('#b6-course');
                        if (sel && !sel.value) {
                            const ctx = currentCourseId();
                            if (ctx) sel.value = ctx;
                        }
                    }
                } catch (e) {}
            }
        });
        $1('#b6-s-x').addEventListener('click', () => { sp.style.display = 'none'; });

        // 结构自检
        $1('#b6-check').addEventListener('click', async () => {
            status('自检中...');
            show('自检中，请稍候...');
            try { show(await selfCheck()); status('自检完成，可复制结果反馈'); }
            catch (e) { show('自检异常：' + e.message); status('自检异常'); }
        });

        // 查成绩
        let scoreCooldown = false;
        $1('#b6-score').addEventListener('click', async () => {
            if (scoreCooldown) { status('查询冷却中...'); return; }
            scoreCooldown = true;
            status('查询中...');
            try {
                const d = await fetchScore();
                show(formatScore(d));
                status('成绩查询完成');
            } catch (e) {
                show('查询异常：' + (e && e.message ? e.message : e));
                status('查询异常');
            } finally {
                setTimeout(() => { scoreCooldown = false; }, 3000);
            }
        });

        // 时长保活（站点自身每 10s 上报，本功能仅防 10 分钟空闲熔断）
        $1('#b6-farm').addEventListener('click', () => {
            const b = $1('#b6-farm');
            if (studyTimer) { stopStudyFarm(); b.textContent = '时长保活（防空闲熔断）'; }
            else { startStudyFarm(); b.textContent = studyTimer ? '停止保活' : '时长保活（防空闲熔断）'; }
        });

        // AI 设置
        loadAiConfig();
        $1('#b6-ai-en').checked = aiConfig.enabled;
        $1('#b6-ai-url').value = aiConfig.baseUrl;
        $1('#b6-ai-key').value = aiConfig.apiKey;
        $1('#b6-ai-model').value = aiConfig.model;
        $1('#b6-ai-save').addEventListener('click', () => {
            aiConfig.enabled = $1('#b6-ai-en').checked;
            aiConfig.baseUrl = $1('#b6-ai-url').value.trim();
            aiConfig.apiKey = $1('#b6-ai-key').value.trim();
            aiConfig.model = $1('#b6-ai-model').value.trim();
            saveAiConfig();
            status('AI 设置已保存' + (aiConfig.enabled ? '（已启用）' : '（未启用）'));
        });

        // 上报设置
        loadReportConfig();
        const syncRp = () => {
            const granted = reportConfig.consent === true && reportConfig.consentVersion === '1.0';
            $1('#b6-rp-auth').style.display = granted ? 'none' : 'block';
            $1('#b6-rp-form').style.display = granted ? 'block' : 'none';
        };
        syncRp();
        $1('#b6-rp-en').checked = reportConfig.enabled;
        $1('#b6-rp-owner').value = reportConfig.owner;
        $1('#b6-rp-repo').value = reportConfig.repo;
        $1('#b6-rp-token').value = reportConfig.token;
        $1('#b6-rp-consent').addEventListener('click', () => {
            if ($1('#b6-consent')) return;
            const m = document.createElement('div');
            m.id = 'b6-consent';
            m.style.cssText = 'position:fixed;inset:0;background:rgba(30,40,50,.5);z-index:2147483647;display:flex;align-items:center;justify-content:center;font:13px/1.7 "Microsoft YaHei",system-ui,sans-serif';
            m.innerHTML =
                '<div style="width:420px;max-width:92vw;background:#F7F9FB;border:1px solid #CBD6E0;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.25);overflow:hidden">' +
                '<div style="background:#33475C;color:#F0F4F7;padding:12px 16px;font-weight:600;font-size:14px;letter-spacing:1px">知情同意书</div>' +
                '<div style="padding:14px 16px;color:#2B3A49;max-height:55vh;overflow:auto">' +
                '<p style="margin:0 0 8px">开启失效上报或 AI 补答后，脚本可能向第三方发送以下数据，请确认后授权：</p>' +
                '<ol style="padding-left:18px;margin:0 0 8px">' +
                '<li>失效自动上报：核心 DOM 连续 10 轮未命中时向您配置的 GitHub 仓库发 issue。内容仅含脚本版本、站点构建版本、已打码路径与脱敏后的结构自检（不含账号、课程 ID 或题目正文），24 小时内去重。</li>' +
                '<li>AI 补答（可选）：启用后，主观题文本将发送至您自行配置的 AI 服务商。</li>' +
                '<li>凭据存储：AI Key 与 GitHub Token 优先保存在油猴隔离存储（GM_setValue），仍建议使用最小权限令牌。</li>' +
                '</ol>' +
                '<p style="margin:0">授权后仍<strong>默认关闭</strong>自动上报，可随时在设置中开关。</p>' +
                '</div>' +
                '<div style="padding:12px 16px;border-top:1px solid #E3E8EE;display:flex;gap:8px;justify-content:flex-end">' +
                '<button id="b6-consent-no" style="padding:7px 14px;background:#fff;color:#5A6B7A;border:1px solid #CBD6E0;border-radius:5px;cursor:pointer">拒绝</button>' +
                '<button id="b6-consent-yes" style="padding:7px 14px;background:#3D6B99;color:#fff;border:none;border-radius:5px;cursor:pointer;font-weight:600">同意并继续</button>' +
                '</div></div>';
            document.body.appendChild(m);
            $1('#b6-consent-yes').addEventListener('click', () => {
                reportConfig.consent = true;
                reportConfig.consentVersion = '1.0';
                saveReportConfig(); syncRp();
                m.remove();
                status('已授权失效上报（仍默认关闭）');
            });
            $1('#b6-consent-no').addEventListener('click', () => {
                reportConfig.consent = false;
                reportConfig.consentVersion = '';
                saveReportConfig(); syncRp();
                m.remove();
                status('已拒绝失效上报授权');
            });
        });
        $1('#b6-rp-save').addEventListener('click', () => {
            reportConfig.enabled = $1('#b6-rp-en').checked;
            reportConfig.owner = $1('#b6-rp-owner').value.trim();
            reportConfig.repo = $1('#b6-rp-repo').value.trim();
            reportConfig.token = $1('#b6-rp-token').value.trim();
            saveReportConfig();
            status('上报设置已保存' + (reportConfig.enabled ? '（已启用）' : '（未启用）'));
        });
        $1('#b6-rp-test').addEventListener('click', async () => {
            reportConfig.enabled = $1('#b6-rp-en').checked;
            reportConfig.owner = $1('#b6-rp-owner').value.trim();
            reportConfig.repo = $1('#b6-rp-repo').value.trim();
            reportConfig.token = $1('#b6-rp-token').value.trim();
            saveReportConfig();
            status('发送测试 issue...');
            const ok = await reportIssue('手动测试上报', true);
            status(ok ? '测试 issue 已发送' : '测试失败（检查 owner/repo/token）');
        });

        log('v' + SCRIPT_VERSION + ' 已加载');

        // 环境提示：装错版本（落在旧站）时直接说明，避免用户以为脚本坏了
        const env = detectEnvironment();
        log('运行环境:', env.kind, '|', env.msg);
        if (env.kind === 'legacy') {
            status('⚠ ' + env.msg);
            const b = $1('#b6-start');
            if (b) { b.disabled = true; b.style.opacity = '0.5'; b.textContent = '本版不支持旧站'; }
            const one = $1('#b6-one');
            if (one) { one.disabled = true; one.style.opacity = '0.5'; }
            const farm = $1('#b6-farm');
            if (farm) { farm.disabled = true; farm.style.opacity = '0.5'; }
        } else {
            status(env.msg);
        }
    }

    // 资源监听与媒体控制器（SPA 路由感知 / 后台 / 多开 / 倍速）
    initResourceObserver();
    try { loadPlaybackConfig(); } catch (e) {}
    initPlaybackController();

    // SPA 路由变化时不重建 UI（面板是 fixed 常驻）
    setTimeout(mkUI, 1500);

    // 跨节导航后自动恢复。
    // 自动刷课靠 location.href 整页跳转推进，页面重载后脚本重新注入 ——
    // 必须从持久化状态恢复「正在自动刷」，否则每跳一次就停住。
    (function resumeAutoRun() {
        const st = getAutoRun();
        if (!st || !st.active) return;
        if (detectEnvironment().kind === 'legacy') return;
        if (!parseReaderRoute() && !isCoursePage()) return;
        const ctx = currentCourseId();
        if (ctx && st.courseId && String(ctx) !== String(st.courseId)) return;
        setTimeout(() => {
            if (running || starting || oneBusy) return;
            if (!(getAutoRun() || {}).active) return;
            const { id: runId } = beginRun();
            const b = $1('#b6-start');
            if (b) b.textContent = '停止';
            running = true; roundCount = 0; noProgressRounds = 0; invalidRounds = 0;
            status('自动刷课：已恢复运行（已处理 ' + ((st.done || []).length) + ' 项）');
            loop(runId);
        }, 2200);
    })();

}

// ============================================================================
// 引擎 B · 旧站站点（/legacy/）—— 包裹在独立作用域内
// ============================================================================
function __TSH_OLD_ENGINE__() {

    'use strict';

    // ================= 工具函数 =================
    const $ = (s, p) => Array.from((p || document).querySelectorAll(s));
    const $1 = (s, p) => (p || document).querySelector(s);
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
    const PAGE_WIN = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

    // 隔离存储（优先 GM_getValue/GM_setValue，避免密钥暴露在页面 localStorage，并与新版引擎共享配置）
    function secretGet(key) {
        try {
            if (typeof GM_getValue === 'function') {
                const v = GM_getValue(key, null);
                if (v !== null && v !== undefined && v !== '') return String(v);
                try {
                    const legacy = localStorage.getItem(key);
                    if (legacy) {
                        if (typeof GM_setValue === 'function') GM_setValue(key, legacy);
                        localStorage.removeItem(key);
                        return legacy;
                    }
                } catch (e) {}
                return null;
            }
            return localStorage.getItem(key);
        } catch (e) { return null; }
    }
    function secretSet(key, val) {
        try {
            const s = String(val);
            if (typeof GM_setValue === 'function') {
                GM_setValue(key, s);
                try { localStorage.removeItem(key); } catch (e) {}
                return;
            }
            localStorage.setItem(key, s);
        } catch (e) {}
    }

    // 跨域 POST（优先 GM_xmlhttpRequest 绕过 CORS，测试/无权限环境回退 fetch）
    async function httpPost(url, headers, body, timeoutMs) {
        if (typeof GM_xmlhttpRequest === 'function') {
            return new Promise((resolve, reject) => {
                GM_xmlhttpRequest({
                    method: 'POST',
                    url: url,
                    headers: headers,
                    data: body,
                    timeout: timeoutMs || 30000,
                    onload: r => resolve({
                        ok: r.status >= 200 && r.status < 300,
                        status: r.status,
                        text: async () => String(r.responseText || ''),
                        json: async () => JSON.parse(r.responseText || '{}')
                    }),
                    onerror: () => reject(new Error('网络错误')),
                    ontimeout: () => { const err = new Error('请求超时'); err.name = 'AbortError'; reject(err); }
                });
            });
        }
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs || 30000);
        try {
            return await fetch(url, { method: 'POST', headers: headers, body: body, signal: ctrl.signal });
        } finally {
            clearTimeout(t);
        }
    }

    const WORDS = ['good', 'well', 'nice', 'great', 'fine', 'best', 'better', 'happy', 'easy', 'hard', 'true', 'right', 'morning', 'evening', 'work', 'study', 'play', 'talk', 'listen', 'speak', 'English'];
    const rw = () => WORDS[rnd(0, WORDS.length)];

    // 派发 click（实测对 Angular (click) 绑定有效）
    function click(el) {
        if (!el) return false;
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
    }
    // 完整鼠标序列（部分组件监听 pointer/mouse 组合，顺序须与真实浏览器一致）
    function clickSeq(el) {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        try {
            el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true }));
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y, button: 0 }));
            el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true }));
            el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y, button: 0 }));
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
        } catch (e) { click(el); }
        return true;
    }

    // 填写 input / contenteditable span（实测填空是 span[contenteditable]，必须设 textContent 并派发 input）
    function fill(el, val) {
        if (!el) return;
        try {
            if (el.tagName === 'SPAN' || el.isContentEditable || el.hasAttribute('contenteditable')) {
                el.textContent = val;
            } else {
                const proto = Object.getPrototypeOf(el);
                const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
                if (desc && desc.set) desc.set.call(el, val); else el.value = val;
            }
        } catch (e) {
            try { el.value = val; } catch (e2) {}
        }
        ['input', 'change', 'blur', 'keyup'].forEach(et => {
            el.dispatchEvent(new Event(et, { bubbles: true, cancelable: true }));
        });
    }

    // ================= 脚本有效性检测 + GitHub Issue 上报 =================
    // 用途：开源托管时，若网站改版导致脚本失效，自动向 GitHub 发 issue（需用户同意；24h 去重防刷）
    const SCRIPT_VERSION = '2.4.0-fix'; // 与 @version 保持一致
    const REPORT_KEY = 'tsh_auto_brush_report';
    let reportConfig = { consent: null, consentVersion: '', enabled: false, owner: '', repo: '', token: '', lastReport: 0 };
    function loadReportConfig() {
        try {
            const s = secretGet(REPORT_KEY);
            if (s) reportConfig = Object.assign(reportConfig, JSON.parse(s));
        } catch (e) {}
    }
    function saveReportConfig() {
        try { secretSet(REPORT_KEY, JSON.stringify(reportConfig)); } catch (e) {}
    }
    // 知情同意书：首次启用弹出（默认不授权上报；同意后才显示并可用上报设置，仍默认关闭）
    function showConsentModal(force) {
        const granted = reportConfig.consent === true && reportConfig.consentVersion === '1.0';
        if (!force && granted) return; // 已按当前版本同意书授权（force=重新授权）
        if ($1('#b6-consent')) return;
        const m = document.createElement('div');
        m.id = 'b6-consent';
        m.style.cssText = 'position:fixed;inset:0;background:rgba(30,40,50,.5);z-index:2147483647;display:flex;align-items:center;justify-content:center;font:13px/1.7 "Microsoft YaHei",sans-serif';
        m.innerHTML =
            '<div style="width:420px;max-width:92vw;background:#F7F9FB;border:1px solid #CBD6E0;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.25);overflow:hidden">' +
            '<div style="background:#33475C;color:#F0F4F7;padding:12px 16px;font-weight:600;font-size:14px;letter-spacing:1px">知情同意书</div>' +
            '<div style="padding:14px 16px;color:#2B3A49;max-height:55vh;overflow:auto">' +
            '<p style="margin:0 0 8px">本脚本在以下情况下可能向第三方发送数据，请阅读后授权：</p>' +
            '<ol style="padding-left:18px;margin:0 0 8px">' +
            '<li>失效自动上报：网站改版导致脚本失效时，可自动向 GitHub 提交 issue。内容仅含脚本版本、打码页面路径、检测结果、时间，24 小时内同版本仅上报一次。</li>' +
            '<li>AI 答题（可选）：启用后，题目文本发送至您自行配置的 AI 服务商。</li>' +
            '<li>凭据存储：AI Key 与 GitHub Token 优先保存在油猴隔离存储（GM_setValue），建议使用最小权限令牌。</li>' +
            '</ol>' +
            '<p style="margin:0">默认<strong>不启用</strong>失效自动上报；授权后仍可在设置面板随时开关或撤销。</p>' +
            '</div>' +
            '<div style="padding:12px 16px;border-top:1px solid #E3E8EE;display:flex;gap:8px;justify-content:flex-end">' +
            '<button id="b6-consent-no" style="padding:7px 14px;background:#fff;color:#5A6B7A;border:1px solid #CBD6E0;border-radius:5px;cursor:pointer">拒绝</button>' +
            '<button id="b6-consent-yes" style="padding:7px 14px;background:#3D6B99;color:#fff;border:none;border-radius:5px;cursor:pointer;font-weight:600">同意并继续</button>' +
            '</div></div>';
        document.body.appendChild(m);
        $1('#b6-consent-yes').addEventListener('click', () => {
            reportConfig.consent = true;
            reportConfig.consentVersion = '1.0';
            saveReportConfig();
            m.remove();
            syncReportArea();
            maybeShowGuide();
        });
        $1('#b6-consent-no').addEventListener('click', () => {
            reportConfig.consent = false;
            reportConfig.consentVersion = '';
            saveReportConfig();
            m.remove();
            syncReportArea();
            maybeShowGuide();
        });
    }

    // 上报区显隐：仅在知情同意书授权（consent=true）后显示表单；未授权显示授权入口（默认不允许）
    function syncReportArea() {
        const form = $1('#b6-rp-form'), auth = $1('#b6-rp-auth');
        if (!form || !auth) return;
        const granted = reportConfig.consent === true && reportConfig.consentVersion === '1.0';
        form.style.display = granted ? 'block' : 'none';
        auth.style.display = granted ? 'none' : 'block';
    }

    // 首次使用引导（知情同意书之后弹出；可随时经主面板"?"重新查看）
    const GUIDE_KEY = 'tsh_auto_brush_guide';
    function maybeShowGuide() {
        try { if (localStorage.getItem(GUIDE_KEY) === '1') return; } catch (e) {}
        showGuide();
    }
    function showGuide() {
        if ($1('#b6-guide')) return;
        const m = document.createElement('div');
        m.id = 'b6-guide';
        m.style.cssText = 'position:fixed;inset:0;background:rgba(30,40,50,.5);z-index:2147483647;display:flex;align-items:center;justify-content:center;font:13px/1.7 "Microsoft YaHei",sans-serif';
        m.innerHTML =
            '<div style="width:440px;max-width:92vw;background:#F7F9FB;border:1px solid #CBD6E0;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.25);overflow:hidden">' +
            '<div style="display:flex;align-items:center;gap:8px;padding:12px 16px;background:#33475C;color:#F0F4F7;font-weight:600;font-size:14px;letter-spacing:1px">' +
            '<span style="width:20px;height:20px;background:#7C93A8;clip-path:polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%);display:inline-flex;align-items:center;justify-content:center;font-size:9px;color:#F4F7FA">R</span>' +
            '使用引导</div>' +
            '<div style="padding:14px 16px;color:#2B3A49;max-height:58vh;overflow:auto">' +
            '<ol style="padding-left:18px;margin:0">' +
            '<li style="margin-bottom:8px"><strong>登录</strong>：打开 www.tsinghuaelt.com 并登录。</li>' +
            '<li style="margin-bottom:8px"><strong>开始刷课</strong>：进入任意练习页，点面板"开始刷课"挂机即可。脚本自动答题、翻页、跨任务/跨单元推进，刷完整门课自动停止。</li>' +
            '<li style="margin-bottom:8px"><strong>AI 答题（可选）</strong>：点主面板"设置"打开设置面板，启用并填入 API 配置；AI 出答案，失败自动回退试错法，答题不中断。</li>' +
            '<li style="margin-bottom:8px"><strong>查成绩 / 刷时长</strong>：随时点主面板对应按钮查看进度；刷学习时长需在练习页挂机。</li>' +
            '<li style="margin-bottom:8px"><strong>失效上报</strong>：需先在知情同意书授权（默认关闭），再在设置面板填写 GitHub 信息并启用。</li>' +
            '<li><strong>限流自动恢复</strong>：偶发"系统繁忙"会冷却约 90 秒自动继续，无需操作。</li>' +
            '</ol>' +
            '</div>' +
            '<div style="padding:12px 16px;border-top:1px solid #E3E8EE;display:flex;gap:8px;justify-content:flex-end">' +
            '<button id="b6-guide-ok" style="padding:7px 16px;background:#3D6B99;color:#fff;border:none;border-radius:5px;cursor:pointer;font-weight:600">开始使用</button>' +
            '</div></div>';
        document.body.appendChild(m);
        $1('#b6-guide-ok').addEventListener('click', () => {
            try { localStorage.setItem(GUIDE_KEY, '1'); } catch (e) {}
            m.remove();
        });
    }
    // 核心 DOM 探针：在课程/练习页上，关键选择器应至少命中 1 个；全缺 → 站点改版
    function checkScriptValidity() {
        if (!/tsinghuaelt\.com/.test(location.hostname)) return true; // 非本站不判
        if (document.readyState !== 'complete') return true; // 页面加载中不判定（避免误报失效）
        const probes = ['button.wy-btn', '.lib-single-item', '.page-next', 'app-course-task-stu', '.courseList', '.uniteTitle'];
        return probes.some(s => $1(s)) === true;
    }
    // 上报 GitHub issue（24h 去重）
    async function reportIssue(reason, isTest) {
        if (!reportConfig.enabled || !reportConfig.owner || !reportConfig.repo || !reportConfig.token || reportConfig.consent !== true || reportConfig.consentVersion !== '1.0') return false;
        const now = Date.now();
        if (!isTest && now - reportConfig.lastReport < 86400000) return false; // 24h 去重
        const title = (isTest ? '[测试报告] ' : '[自动报告] ') + '清华社刷课脚本可能失效 v' + SCRIPT_VERSION;
        // 打码页面：剥离 query/hash，数字型课程/用户 ID 替换为占位符（公开 issue 可见，防泄漏）
        const pathMasked = location.pathname
            .replace(/course-study-student\/\d+\/(\d+)/, 'course-study-student/{bookId}/{courseId}')
            .replace(/course-student\/(\d+)\/study/, 'course-student/{courseId}/study');
        const safePage = location.origin + pathMasked;
        const body = [
            '**脚本版本**：v' + SCRIPT_VERSION,
            '**站点**：https://www.tsinghuaelt.com',
            '**页面**：' + safePage.slice(0, 120),
            '**时间**：' + new Date().toLocaleString('zh-CN'),
            '**检测**：核心 DOM 探针全未命中（站点可能改版）',
            '**原因**：' + (reason || '脚本失效检测触发')
        ].join('\n');
        try {
            const resp = await httpPost(
                'https://api.github.com/repos/' + encodeURIComponent(reportConfig.owner) + '/' + encodeURIComponent(reportConfig.repo) + '/issues',
                {
                    'Authorization': 'Bearer ' + reportConfig.token,
                    'Content-Type': 'application/json',
                    'Accept': 'application/vnd.github+json',
                    'X-GitHub-Api-Version': '2022-11-28'
                },
                JSON.stringify({ title: title, body: body }),
                30000
            );
            if (resp.ok) {
                if (!isTest) {
                    reportConfig.lastReport = now;
                    saveReportConfig();
                }
                status(isTest ? '测试 issue 已发送' : '已自动上报 issue（24h 内不再重复）');
                return true;
            }
            status('上报失败（HTTP ' + resp.status + '，检查 token 权限）');
        } catch (e) {
            status('上报失败（网络）');
        }
        return false;
    }

    // ================= AI 配置与调用（OpenAI 兼容） =================
    const AI_STORAGE_KEY = 'tsh_auto_brush_ai';
    const AMAP = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, H: 7, I: 8, J: 9 };
    let aiConfig = { enabled: false, baseUrl: '', apiKey: '', model: '' };
    function loadAiConfig() {
        try {
            const s = secretGet(AI_STORAGE_KEY);
            if (s) aiConfig = Object.assign(aiConfig, JSON.parse(s));
        } catch (e) {}
    }
    function saveAiConfig() {
        try { secretSet(AI_STORAGE_KEY, JSON.stringify(aiConfig)); } catch (e) {}
    }
    function aiEnabled() {
        return !!(aiConfig.enabled && aiConfig.baseUrl && aiConfig.apiKey && aiConfig.model);
    }
    // OpenAI 兼容 chat/completions 调用，返回文本内容；失败/超时返回 null
    async function aiAsk(prompt) {
        if (!aiEnabled()) return null;
        const url = aiConfig.baseUrl.replace(/\/+$/, '') + '/chat/completions';
        try {
            const resp = await httpPost(
                url,
                { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + aiConfig.apiKey },
                JSON.stringify({
                    model: aiConfig.model,
                    messages: [{ role: 'user', content: prompt }],
                    temperature: 0.1,
                    max_tokens: 1024
                }),
                15000
            );
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const data = await resp.json();
            const content = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
            return typeof content === 'string' ? content.trim() : null;
        } catch (e) {
            // 网络超时 / 连接失败 / 限流等：提示并回退试错法（不中断答题）
            status('AI 请求失败（' + (e.name === 'AbortError' ? '超时' : '网络/连接') + '），已回退试错法');
            return null;
        }
    }

    // ================= 成绩查询与学习时长（综合成绩） =================
    // 请求签名（与站点拦截器同算法；依赖宿主页面暴露的 CryptoJS）
    function makeSigned(url) {
        try {
            const cu = JSON.parse(localStorage.getItem('tsinghuayingyu-front.currUser') || '{}');
            const cryptoLib = PAGE_WIN.CryptoJS || window.CryptoJS || (typeof CryptoJS !== 'undefined' ? CryptoJS : null);
            if (!cu.id || !cryptoLib || !cryptoLib.MD5) return null;
            const f = (crypto.randomUUID ? crypto.randomUUID() : 'x'.repeat(36));
            const rid = Math.floor(100000 + Math.random() * 900000) + '';
            const m = url + (url.indexOf('?') > -1 ? '&' : '?')
                + 'clientTime=' + f + '&diResU=' + cu.id + '&diLoohcs=' + cu.schoolId
                + '&version=3.0.149&request_id=' + rid;
            const x = m.split('?')[1].split('&').map(k => k.split('=')[0]).sort().join('');
            return { url: m, sign: cryptoLib.MD5((cu.serverTime || '') + f + x + cu.id).toString() };
        } catch (e) { return null; }
    }
    function getCourseId() {
        // 练习页 /course-study-student/{bookId}/{courseId}/... 与 主页 /course-student/{courseId}/study
        let m = location.pathname.match(/course-study-student\/\d+\/(\d+)/);
        if (m) return m[1];
        m = location.pathname.match(/course-student\/(\d+)\/study/);
        return m ? m[1] : null;
    }
    // 查综合成绩（POST /tsenglish/course/stuGeneralScore；注意 POST 有约 1 次/秒频率限制）
    async function fetchScore() {
        const courseId = getCourseId();
        const cu = JSON.parse(localStorage.getItem('tsinghuayingyu-front.currUser') || '{}');
        if (!courseId || !cu.id) return null;
        const s = makeSigned('/tsenglish/course/stuGeneralScore?id=' + courseId + '&userId=' + cu.id);
        if (!s) return null;
        const res = await fetch(s.url, { method: 'POST', headers: { 'sign': s.sign, 'Content-Type': 'application/json' }, body: '{}' });
        const body = await res.text();
        // 频率限制（HTTP 530）或业务拦截提示
        if (res.status === 530 || body.indexOf('系统繁忙') > -1 || body.indexOf('频繁') > -1) {
            return { blocked: true };
        }
        if (res.status !== 200) return null;
        try { return JSON.parse(body); } catch (e) { return null; }
    }
    function formatScore(data) {
        if (data && data.blocked) return '⚠ 触发频率限制（HTTP 530），请等待 30 秒后再试，勿连续点击';
        if (!data || !data.object) return '查询失败（需在课程页且已登录）';
        const cv = data.object.courseScoreVo, ev = data.object.examSetVo, sv = data.object.stuScoreVo;
        if (!cv || !ev || !sv) return '返回数据异常';
        const lines = [];
        lines.push('综合成绩: ' + cv.score + ' 分 | 排名 ' + cv.rank);
        lines.push('最高 ' + cv.maxScore + ' / 最低 ' + cv.minScore + ' / 平均 ' + cv.avgScore);
        const dims = [
            ['学习时长', sv.studyTimeScore, ev.studyTimeRate, sv.studyTime],
            ['完成率', sv.completeScore, ev.completeRate, sv.complete + '%'],
            ['学习得分', sv.studyScore, ev.studyScoreRate, ''],
            ['作业', sv.homeworkScore, ev.homeworkScoreRate, ''],
            ['测试', sv.testScore, ev.testRate, ''],
            ['期末', sv.endScore, ev.endRate, '']
        ];
        for (const [name, score, rate, extra] of dims) {
            if (rate > 0) lines.push(name + ': ' + score + '/' + rate + (extra ? '（' + extra + '）' : ''));
        }
        return lines.join('\n');
    }

    // ---- 学习时长刷取 ----
    // 机制：页面 setInterval 每 10 秒自动上报 course/studyTimeCountNew（挂机即涨）；
    // 后端对高频重放去重（实测 30 次 300ms 间隔不累计），只能按真实时间节奏累计。
    // 本模块：hook 捕获页面真实上报地址（含 stuKey），并兜底定时重放（页面切走也尽量续报）。
    let studyReport = null;   // 捕获的 {method, url, sign}（每次页面上报自动刷新）
    let studyTimer = null;
    let studyCount = 0;
    let studyHooked = false;
    function hookStudyReport() {
        if (studyHooked) return;
        try {
            const XHR = PAGE_WIN.XMLHttpRequest || XMLHttpRequest;
            if (!XHR || !XHR.prototype) return;
            studyHooked = true;
            const origOpen = XHR.prototype.open;
            const origSet = XHR.prototype.setRequestHeader;
            const origSend = XHR.prototype.send;
            XHR.prototype.open = function (m, u) { this.__m = m; this.__u = u; this.__h = {}; return origOpen.apply(this, arguments); };
            XHR.prototype.setRequestHeader = function (k, v) {
                if (!this.__h) this.__h = {};
                if (k.toLowerCase() === 'sign') this.__h.sign = v;
                return origSet.apply(this, arguments);
            };
            XHR.prototype.send = function (b) {
                // 每次捕获刷新（不一次性锁死），确保拿到最新 URL+sign，且校验 sign 存在
                if (this.__u && this.__u.indexOf('studyTimeCountNew') > -1 && this.__h && this.__h.sign) {
                    studyReport = { method: this.__m || 'GET', url: this.__u, sign: this.__h.sign };
                }
                return origSend.apply(this, arguments);
            };
        } catch (e) {}
    }
    function startStudyFarm() {
        if (studyTimer) return;
        hookStudyReport();
        studyCount = 0;
        studyTimer = setInterval(async () => {
            // 离开练习页则自动停止（防 SPA 路由后上报旧地址）
            if (!isExercisePage()) { stopStudyFarm(); return; }
            if (studyReport) {
                try {
                    await fetch(studyReport.url, {
                        method: studyReport.method,
                        headers: studyReport.sign ? { 'sign': studyReport.sign } : {}
                    });
                    studyCount++;
                    status('刷时长中 第' + studyCount + ' 次（挂机累计）');
                } catch (e) { status('刷时长上报失败: ' + e.message); }
            } else {
                status('等待捕获学习时长上报地址...');
            }
        }, 10000);
        status('刷时长开始（每10秒上报，挂机累计）');
    }
    function stopStudyFarm() {
        if (studyTimer) { clearInterval(studyTimer); studyTimer = null; }
        const b = $1('#b6-farm');
        if (b) { b.textContent = '刷学习时长'; b.style.background = '#fff'; }
        status('刷时长已停止');
    }

    // ================= 页面识别 =================
    function isCourseHome() {
        return /\/course-student\/\d+\/study/.test(location.pathname)
            || /\/studentcourse/.test(location.pathname)
            || !!$1('.courseList') || !!$1('.uniteTitle');
    }
    function isExercisePage() {
        return location.pathname.indexOf('/course-study-student/') !== -1 || !!$1('app-course-task-stu');
    }

    // ================= 题型检测 =================
    function detectType() {
        if ($1('lib-video-exercise-cs-study') || $1('#J_prismPlayer') || $1('.prism-player')) return 'video';
        if ($1('lib-listen-and-repeat-exercise-cs-study') || $('.lib-listen-container').length) return 'listen_repeat';
        if ($1('lib-oral-brief-exercise-cs-study') || $1('lib-free-assess-exercise-cs-study') || $1('lib-paragraph-assess-exercise-cs-study')) return 'oral';
        if ($1('lib-role-play-exercise-cs-study') || $('.lib-role-select-item').length) return 'roleplay';
        if ($1('lib-judge-exercise-cs-study') || $('.lib-judge-radio').length) return 'judge';
        if ($1('lib-drop-down-exercise-cs-study') || $('.lib-drop-down-container').length || $('.lib-drop-down-item-select').length) return 'dropdown';
        if ($1('lib-fill-blank-exercise-cs-study') || $('.lib-fill-blank-do-input-left').length) return 'fill';
        if ($1('lib-drag-drop-one-exercise-cs-study') || $1('lib-drag-drop-many-exercise-cs-study') || $1('lib-paragraph-drop-exercise-cs-study') || $('.lib-drag-box').length || $('.lib-drag-item').length) return 'drag';
        if ($1('lib-multiple-choice-exercise-cs-study') || $1('lib-single-choice-exercise-cs-study')) {
            // 多选组件名或 no-choices 图标
            if ($1('lib-multiple-choice-exercise-cs-study') || $('.lib-single-item-img img[src*="no-choices"]').length) return 'multiple';
            return 'single';
        }
        if ($('.lib-single-box').length) {
            return $('.lib-single-item-img img[src*="no-choices"]').length ? 'multiple' : 'single';
        }
        if ($('.lib-textarea-container').length || $('.img-blank-answer').length) return 'listen_fill';
        return 'unknown';
    }

    // 页面是否处于"已作答完成"状态（按钮只剩 Retry，且无 Submit）
    function isAnsweredState() {
        const btns = $('button.wy-btn').map(b => (b.textContent || '').trim());
        return btns.includes('Retry') && !btns.includes('Submit');
    }
    // 是否处于可作答状态（有 Submit 按钮）
    function isAnsweringState() {
        return $('button.wy-btn').some(b => (b.textContent || '').trim() === 'Submit');
    }

    // ================= 按钮 =================
    function findBtn(texts) {
        const all = $('button.wy-btn, button.ant-btn, .wy-course-btn-right button, button[class*="btn"]');
        for (const b of all) {
            if (!b.isConnected) continue;
            const st = getComputedStyle(b);
            if (st.display === 'none' || st.visibility === 'hidden') continue;
            const t = (b.textContent || '').replace(/\s+/g, '').toLowerCase();
            for (const tx of texts) {
                if (t.indexOf(tx.toLowerCase()) >= 0) return b;
            }
        }
        return null;
    }
    async function clickSubmit() {
        await sleep(rnd(800, 2000));
        const b = findBtn(['Submit', '提交']);
        if (b) { click(b); await sleep(rnd(1500, 3500)); return true; }
        return false;
    }

    // 智能提交：先播放页面音频（听力题需播完才能提交），点击 Submit，并确认提交成功（按钮变 Retry）
    async function submitSmart() {
        await sleep(rnd(600, 1500));
        const audio = $1('lib-audio-player audio, .show-audio audio, audio');
        if (audio) {
            try {
                audio.muted = true; // 静音播放，绕过浏览器自动播放策略
                const p = audio.play();
                if (p && p.catch) p.catch(() => {});
                audio.playbackRate = 4;
            } catch (e) {}
            await sleep(rnd(2000, 3500));
            // 播放被拦截（仍处于暂停）→ 直接快进到结尾
            if (audio.paused) {
                try { audio.currentTime = (audio.duration || 60) - 1; } catch (e) {}
            }
        }
        let b = findBtn(['Submit', '提交']);
        if (b) { click(b); }
        await sleep(rnd(2500, 4000));
        if (isAnsweredState()) return true;
        // 首次提交未生效：尝试快进音频后，等待 3 秒（频率限制窗口）再重试一次
        if (audio) {
            try { audio.currentTime = (audio.duration || 60) - 1; } catch (e) {}
        }
        await sleep(3000);
        b = findBtn(['Submit', '提交']);
        if (b) { click(b); await sleep(rnd(3000, 4000)); }
        if (isAnsweredState()) return true;
        // 二次提交仍失败 → 疑似触发频率限制（HTTP 530 / 系统繁忙），标记停止
        rateLimited = true;
        return false;
    }
    async function clickRetry() {
        await sleep(rnd(800, 1500));
        const b = findBtn(['Retry', '重试', '重做']);
        if (b) { click(b); await sleep(rnd(1500, 3000)); return true; }
        return false;
    }

    // ================= AI 猜测（按题型构造 prompt） =================
    // 单选/多选：返回每题字母答案数组（如 ['A','BC']）；失败返回 null
    async function aiGuessChoice(groups, isMultiple) {
        if (!aiEnabled()) return null;
        const lines = [];
        groups.forEach((g, i) => {
            const stem = $1('.exercise-content, .default-stem-content, [class*="stem"]', g);
            const items = $('.lib-single-item', g);
            const opts = items.map((it, j) => {
                const label = $1('.lib-single-item-order', it);
                return (label ? (label.textContent || '').trim() : String.fromCharCode(65 + j)) + '. ' + (it.textContent || '').trim().replace(/\s+/g, ' ');
            });
            lines.push('题目' + (i + 1) + '：' + (stem ? (stem.textContent || '').trim().replace(/\s+/g, ' ') : '(无文字题目，可能是听力题，请根据选项语义推断)'));
            lines.push('选项：' + opts.join('  '));
        });
        const prompt = '你是英语在线学习平台的答题助手。根据题目和选项，给出正确答案的字母。'
            + (isMultiple ? '多选题：每行输出该题所有正确字母，用逗号分隔（如 A,C,D）。' : '单选题：每行只输出一个字母（如 A）。')
            + '严格按题目顺序输出，每题一行，不要输出任何解释或其他文字。\n\n' + lines.join('\n');
        const out = await aiAsk(prompt);
        if (!out) return null;
        const answers = out.split(/\n+/).map(l => (l.match(/[A-Ja-j]/g) || []).map(x => x.toUpperCase()).join('')).filter(Boolean);
        return answers.length ? answers : null;
    }

    // 判断：返回每行 T/F
    async function aiGuessJudge(rows) {
        if (!aiEnabled()) return null;
        const lines = rows.map((r, i) => (i + 1) + '. ' + (r.textContent || '').trim().replace(/\s+/g, ' '));
        const prompt = '判断以下英语句子描述的正误（True/False）。严格按题目顺序，每行只输出 T 或 F，不要输出任何解释或其他文字。\n\n' + lines.join('\n');
        const out = await aiAsk(prompt);
        if (!out) return null;
        const answers = out.split(/\n+/).map(l => { const m = l.match(/[TFtf]/); return m ? m[0].toUpperCase() : ''; }).filter(Boolean);
        return answers.length ? answers : null;
    }

    // 下拉：返回每空答案文本
    async function aiGuessDropdown(sels) {
        if (!aiEnabled()) return null;
        const words = $('.lib-select-word-list-content-item-main').map(w => (w.textContent || '').trim()).filter(Boolean);
        const dir = $1('.exercise-directiveContent');
        const lines = sels.map((sel, i) => {
            const item = sel.closest('.lib-drop-down-item');
            const numEl = item ? $1('.lib-drop-down-item-content', item) : null;
            return '空' + (i + 1) + '：' + (numEl ? (numEl.textContent || '').trim() : '');
        });
        const prompt = '你是英语在线学习平台的答题助手。根据题干和候选词，为每个空选择正确的单词。'
            + '候选词：' + (words.join(', ') || '(无)')
            + '\n严格按空的顺序，每行输出一个空对应的词，不要输出任何解释或其他文字。\n\n'
            + '题干：' + (dir ? (dir.textContent || '').trim().replace(/\s+/g, ' ') : '(无文字题干)') + '\n'
            + lines.join('\n');
        const out = await aiAsk(prompt);
        if (!out) return null;
        const answers = out.split(/\n+/).map(l => l.replace(/^\d+[.、)\s]+/, '').trim()).filter(Boolean);
        return answers.length ? answers : null;
    }

    // 填空：返回每空答案文本
    async function aiGuessFill(inputs) {
        if (!aiEnabled()) return null;
        const dir = $1('.exercise-directiveContent');
        const prompt = '你是英语在线学习平台的答题助手。根据题干上下文，填写每个空。'
            + '严格按空的顺序，每行输出一个空的答案（可以是不定冠词、介词、动词形式等），不要输出任何解释或其他文字。\n\n'
            + '题干：' + (dir ? (dir.textContent || '').trim().replace(/\s+/g, ' ') : '(无文字题干，请根据上下文推断)')
            + '\n共 ' + inputs.length + ' 个空，请输出 ' + inputs.length + ' 行。';
        const out = await aiAsk(prompt);
        if (!out) return null;
        const answers = out.split(/\n+/).map(l => l.replace(/^\d+[.、)\s]+/, '').trim()).filter(Boolean);
        return answers.length ? answers : null;
    }

    // ================= 单选/多选 =================
    // 每题组：lib-adap-group/lib-adap-exercise 外层容器 > 内层题型组件；取最内层组件
    function getQuizGroups() {
        const innerSel = 'lib-single-choice-exercise-cs-study, lib-single-choice-exercise-tb-study, lib-multiple-choice-exercise-cs-study';
        let groups = $('lib-adap-group-exercise-cs-study, lib-adap-exercise-cs-study, ' + innerSel);
        // 去重：保留不含任何内层组件的组（即最内层题型组件本身）
        groups = groups.filter(g => !g.querySelector(innerSel));
        if (groups.length === 0) {
            // 直接单选容器
            const boxes = $('.lib-single-box');
            groups = boxes;
        }
        return groups;
    }

    // 点击某组的第 idx 个选项（单选点击 p，实测有效）
    function clickOption(group, idx) {
        const items = $('.lib-single-item', group);
        const it = items[idx];
        if (!it) return false;
        const p = $1('p.lib-single-item-one, .lib-single-item-content', it);
        click(p || it);
        return true;
    }

    // 从已提交的 DOM 读正确答案（.lib-single-cs-answer span）
    function readChoiceAnswers() {
        const groups = getQuizGroups();
        const answers = [];
        for (const g of groups) {
            const spans = $('.lib-single-cs-answer span', g);
            if (spans.length) {
                answers.push(spans.map(s => (s.textContent || '').trim()).filter(Boolean).join(''));
            } else {
                answers.push('');
            }
        }
        return answers;
    }

    async function solveChoice(isMultiple) {
        const groups = getQuizGroups();
        if (groups.length === 0) return 'no-groups';
        // ---- 试错：优先 AI 猜测，失败则随机 ----
        const aiAns = await aiGuessChoice(groups, isMultiple);
        if (aiAns) status('AI 答案: ' + aiAns.join(', '));
        for (let i = 0; i < groups.length; i++) {
            const g = groups[i];
            const items = $('.lib-single-item', g);
            if (items.length === 0) continue;
            const guess = aiAns && aiAns[i];
            if (guess) {
                // AI 答案直接点选
                for (const ch of guess) {
                    const idx = AMAP[ch.toUpperCase()];
                    if (idx !== undefined) { clickOption(g, idx); await sleep(rnd(150, 350)); }
                }
            } else if (isMultiple) {
                // 多选随机选 1~3 个
                const n = rnd(1, Math.min(3, items.length) + 1);
                const chosen = new Set();
                for (let k = 0; k < n; k++) {
                    let idx = rnd(0, items.length);
                    if (chosen.has(idx)) { k--; continue; }
                    chosen.add(idx);
                    clickOption(g, idx);
                }
            } else {
                clickOption(g, rnd(0, items.length));
            }
            await sleep(rnd(150, 400));
        }
        await submitSmart();
        // ---- 读答案 ----
        const answers = readChoiceAnswers();
        if (!answers.length || answers.every(a => !a)) {
            // fallback：从 wy-lib-right 标记读
            return 'no-answer';
        }
        // ---- Retry 重做 ----
        if (!await clickRetry()) return 'no-retry';
        await sleep(rnd(500, 1200));
        // ---- 按答案填 ----
        const groups2 = getQuizGroups();
        for (let i = 0; i < groups2.length; i++) {
            const g = groups2[i];
            const ans = answers[i] || '';
            for (const ch of ans) {
                const idx = AMAP[ch.toUpperCase()];
                if (idx !== undefined) { clickOption(g, idx); await sleep(rnd(120, 300)); }
            }
        }
        await sleep(rnd(300, 800));
        await submitSmart();
        return 'done';
    }

    // ================= 判断 =================
    async function solveJudge() {
        const rows = $('.lib-judge-left-item');
        const cols = $('.lib-judge-right-item-text');
        if (rows.length === 0 || cols.length === 0) return 'no-structure';
        // 每行 T/F 列数（实测为 2）
        const colCount = $('.lib-judge-right-item').length ? ($('.lib-judge-right-item')[0].querySelectorAll('.lib-judge-right-item-i').length || 2) : 2;
        // ---- 试错：优先 AI 猜测，失败每行点第一列 ----
        const aiAns = await aiGuessJudge(rows);
        if (aiAns) status('AI 答案: ' + aiAns.join(','));
        const radios = $('.lib-judge-radio');
        for (let i = 0; i < rows.length; i++) {
            if (aiAns && aiAns[i]) {
                // 按 AI 答案点对应列
                for (let c = 0; c < colCount; c++) {
                    const radio = radios[i * colCount + c];
                    if (!radio) continue;
                    const item = radio.closest('.lib-judge-right-item-i');
                    const txt = item ? $1('.lib-judge-right-item-text', item) : null;
                    if (txt && (txt.textContent || '').trim() === aiAns[i]) { clickSeq(radio); break; }
                }
            } else {
                const r = radios[i * colCount];
                if (r) clickSeq(r);
            }
            await sleep(rnd(150, 350));
        }
        await submitSmart();
        // ---- 读答案：Key 区或 wy-lib-right 标记 ----
        const keys = [];
        const keyTexts = $('.lib-judge-info .lib-judge-info-text, .lib-judge-info-text');
        if (keyTexts.length) {
            for (const k of keyTexts) keys.push((k.textContent || '').trim());
        } else {
            // fallback: 从每行的 wy-lib-right 读
            const rightRows = $('.lib-judge-right-item');
            for (const rr of rightRows) {
                const correct = $1('.wy-lib-right, .lib-judge-right-item-i.lib-judge-right', rr);
                if (correct) {
                    const txt = $1('.lib-judge-right-item-text', correct);
                    keys.push(txt ? (txt.textContent || '').trim() : '');
                } else keys.push('');
            }
        }
        if (!keys.length || keys.every(k => !k)) return 'no-answer';
        // ---- Retry ----
        if (!await clickRetry()) return 'no-retry';
        await sleep(rnd(500, 1200));
        // ---- 按答案填 ----
        const radios2 = $('.lib-judge-radio');
        for (let i = 0; i < keys.length; i++) {
            const want = keys[i];
            for (let c = 0; c < colCount; c++) {
                const radio = radios2[i * colCount + c];
                if (!radio) continue;
                const item = radio.closest('.lib-judge-right-item-i');
                const txt = item ? $1('.lib-judge-right-item-text', item) : null;
                if (txt && (txt.textContent || '').trim() === want) { clickSeq(radio); await sleep(rnd(150, 350)); }
            }
        }
        await sleep(rnd(300, 800));
        await submitSmart();
        return 'done';
    }

    // ================= 下拉 =================
    // 取当前展开的 nz-select 下拉选项（下拉渲染在 body，同一时刻通常只有一个展开）
    function getOpenDropdownOptions() {
        const dd = $1('.ant-select-dropdown:not(.ant-select-dropdown-hidden), .ant-select-dropdown:not([style*="display: none"])');
        return dd ? $('.ant-select-item-option, .ant-select-dropdown-menu-item', dd) : [];
    }

    async function solveDropdown() {
        const sels = $('.lib-drop-down-item-select nz-select, .lib-drop-down-item-select .ant-select, .ant-select');
        if (sels.length === 0) return 'no-selects';
        // ---- 试错：优先 AI 猜测，失败随机选 ----
        const aiAns = await aiGuessDropdown(sels);
        if (aiAns) status('AI 答案: ' + aiAns.join(', '));
        for (let i = 0; i < sels.length; i++) {
            const sel = sels[i];
            const trigger = $1('.ant-select-selection, .ant-select', sel) || sel;
            clickSeq(trigger);
            await sleep(rnd(400, 800));
            const opts = getOpenDropdownOptions();
            if (!opts.length) continue;
            let picked = null;
            if (aiAns && aiAns[i]) {
                picked = opts.find(o => (o.textContent || '').trim() === aiAns[i]) || null;
            }
            if (picked) clickSeq(picked);
            else clickSeq(opts[rnd(0, opts.length)]);
            await sleep(rnd(200, 400));
        }
        await submitSmart();
        // ---- 读答案：每个 .lib-edit-score.lib-edit-score-tb 里 Key 后的 span ----
        const keys = [];
        $('.lib-edit-score.lib-edit-score-tb span.wy-lib-cs-key, .lib-edit-score span.wy-lib-cs-key').forEach(k => {
            const next = k.nextElementSibling;
            if (next) keys.push((next.textContent || '').trim());
        });
        if (!keys.length) {
            // fallback: 选项 wy-lib-right 标记
            const items = $('.lib-drop-down-item');
            for (const it of items) {
                const right = $1('.wy-lib-right', it);
                keys.push(right ? (right.textContent || '').trim() : '');
            }
        }
        if (!keys.length || keys.every(k => !k)) return 'no-answer';
        // ---- Retry ----
        if (!await clickRetry()) return 'no-retry';
        await sleep(rnd(500, 1200));
        // ---- 按答案填 ----
        const sels2 = $('.lib-drop-down-item-select nz-select, .lib-drop-down-item-select .ant-select, .ant-select');
        for (let i = 0; i < sels2.length && i < keys.length; i++) {
            const sel = sels2[i];
            const trigger = $1('.ant-select-selection, .ant-select', sel) || sel;
            clickSeq(trigger);
            await sleep(rnd(400, 800));
            const opts = getOpenDropdownOptions();
            for (const o of opts) {
                if ((o.textContent || '').trim() === keys[i]) { clickSeq(o); break; }
            }
            await sleep(rnd(200, 400));
        }
        await sleep(rnd(300, 800));
        await submitSmart();
        return 'done';
    }

    // ================= 填空 =================
    async function solveFill() {
        let inputs = $('.lib-fill-blank-do-input-left, .lib-textarea-container textarea, .img-blank-answer input');
        if (inputs.length === 0) return 'no-inputs';
        // ---- 试错：优先 AI 猜测，失败随机填 ----
        const aiAns = await aiGuessFill(inputs);
        if (aiAns) status('AI 答案: ' + aiAns.join(', '));
        for (let i = 0; i < inputs.length; i++) {
            fill(inputs[i], (aiAns && aiAns[i]) ? aiAns[i] : rw());
            await sleep(rnd(100, 250));
        }
        await submitSmart();
        // ---- 读答案：优先 .lib-edit-score.lib-edit-score-tb 的 Key 后 span（与下拉题同结构），兜底旧 data-type 结构 ----
        let anyVary = false;
        const ans = [];
        $('.lib-edit-score.lib-edit-score-tb span.wy-lib-cs-key, .lib-edit-score span.wy-lib-cs-key').forEach(k => {
            const next = k.nextElementSibling;
            if (!next) return;
            const t = (next.textContent || '').trim();
            if (t.toLowerCase().indexOf('vary') >= 0) { anyVary = true; ans.push('*ANY*'); }
            else ans.push(t);
        });
        if (!ans.length) {
            $('.lib-edit-score span[data-type="1"]').forEach(el => {
                const t = (el.textContent || '').trim();
                if (t.toLowerCase().indexOf('vary') >= 0) { anyVary = true; ans.push('*ANY*'); }
                else ans.push(t);
            });
        }
        if (!ans.length) return 'no-answer';
        // ---- Retry ----
        if (!await clickRetry()) return 'no-retry';
        await sleep(rnd(500, 1200));
        // ---- 按答案填 ----
        const inputs2 = $('.lib-fill-blank-do-input-left, .lib-textarea-container textarea, .img-blank-answer input');
        for (let i = 0; i < inputs2.length; i++) {
            const v = ans[i] === '*ANY*' ? rw() : (ans[i] || rw());
            fill(inputs2[i], v);
            await sleep(rnd(100, 250));
        }
        await sleep(rnd(300, 800));
        await submitSmart();
        return 'done';
    }

    // ================= 跟读/录音 =================
    async function solveListenRepeat() {
        // 每个句子：点"录音" → 录 1.5~3 秒 → 点"停止"（出现"播放"按钮即录音成功）
        const items = $('.lib-listen-item');
        for (const item of items) {
            const rec = $1('img[title="录音"], .lib-listen-item-right-img img:last-child', item);
            if (rec) {
                clickSeq(rec);
                await sleep(rnd(1500, 2500));
                const stop = $1('img[title="停止"]', item);
                if (stop) clickSeq(stop);
                await sleep(rnd(400, 900));
            }
        }
        await sleep(rnd(2000, 4000)); // 等录音上传/评测
        await submitSmart();
        return 'done';
    }

    // ================= 口语 =================
    async function solveOral() {
        // 找录音按钮：完成"录音 → 停止"
        const recBtn = $1('img[title="录音"], .lib-oral-img, [class*="record"]');
        if (recBtn) {
            clickSeq(recBtn);
            await sleep(rnd(2000, 3000));
            const stop = $1('img[title="停止"]');
            if (stop) clickSeq(stop);
        }
        await sleep(rnd(2000, 4000));
        await submitSmart();
        return 'done';
    }

    // ================= 角色扮演 =================
    async function solveRoleplay() {
        const items = $('.lib-role-select-item');
        if (items.length) { clickSeq(items[0]); await sleep(rnd(400, 800)); }
        const start = $1('.lib-role-select-start button, button[class*="start"]');
        if (start) { click(start); await sleep(rnd(2000, 4000)); }
        // 对话/录音兜底：若出现录音按钮，录几秒后停止
        const recBtn = $1('img[title="录音"]');
        if (recBtn) {
            clickSeq(recBtn);
            await sleep(rnd(2000, 3000));
            const stop = $1('img[title="停止"]');
            if (stop) clickSeq(stop);
            await sleep(rnd(1000, 2000));
        }
        await submitSmart();
        return 'done';
    }

    // ================= 拖拽 =================
    async function solveDrag() {
        const items = $('.lib-drag-item, [class*="drag-item"]');
        const zones = $('.lib-drag-item-place, .lib-drop-zone, [class*="drop-zone"], .blank, .lib-drag-ffzz');
        if (items.length === 0) return 'no-items';
        // 用 pointer 事件模拟拖拽
        async function dragTo(from, to) {
            if (!from || !to) return;
            const fr = from.getBoundingClientRect(), tr = to.getBoundingClientRect();
            const sx = fr.left + fr.width / 2, sy = fr.top + fr.height / 2;
            const tx = tr.left + tr.width / 2, ty = tr.top + tr.height / 2;
            from.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: sx, clientY: sy, button: 0, pointerId: 1 }));
            await sleep(80);
            const steps = 10;
            for (let i = 1; i <= steps; i++) {
                const x = sx + (tx - sx) * i / steps, y = sy + (ty - sy) * i / steps;
                from.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1 }));
                await sleep(30);
            }
            to.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: tx, clientY: ty, button: 0, pointerId: 1 }));
            await sleep(150);
        }
        // ---- 试错 ----
        for (let i = 0; i < Math.min(items.length, zones.length); i++) {
            await dragTo(items[i], zones[i]);
            await sleep(rnd(150, 350));
        }
        await submitSmart();
        // ---- 读答案 ----
        let ans = [];
        $('.lib-drag-answer span, .lib-drag-answer-box span, [class*="drag-answer"] span').forEach(el => ans.push((el.textContent || '').trim()));
        if (!ans.length || ans.every(a => !a)) return 'no-answer';
        if (!await clickRetry()) return 'no-retry';
        await sleep(rnd(500, 1200));
        // ---- 按答案填 ----
        const items2 = $('.lib-drag-item, [class*="drag-item"]');
        const zones2 = $('.lib-drag-item-place, .lib-drop-zone, [class*="drop-zone"], .blank, .lib-drag-ffzz');
        for (let j = 0; j < ans.length && j < zones2.length; j++) {
            for (let k = 0; k < items2.length; k++) {
                if ((items2[k].textContent || '').trim() === ans[j]) { await dragTo(items2[k], zones2[j]); break; }
            }
        }
        await sleep(rnd(300, 800));
        await submitSmart();
        return 'done';
    }

    // ================= 视频 =================
    async function solveVideo() {
        const v = $1('#J_prismPlayer video') || $1('.prism-player video') || $1('video');
        if (v) {
            try {
                v.muted = true;
                v.playbackRate = 16;
                if (v.paused) v.play().catch(() => {});
                if (v.duration && v.duration > 5) v.currentTime = v.duration - 2;
            } catch (e) {}
        }
        const bigBtn = $1('.prism-big-play-btn, .prism-player .prism-big-play-btn');
        if (bigBtn) click(bigBtn);
        await sleep(rnd(6000, 10000));
        if (v && v.duration && v.duration > 5) { try { v.currentTime = v.duration - 1; } catch (e) {} }
        // Aliplayer 直接跳结尾
        try {
            const player = PAGE_WIN['player'] || window['player'] || null;
            if (player && player.seek) player.seek(player.getDuration ? player.getDuration() - 1 : 999999);
        } catch (e) {}
        await sleep(rnd(3000, 5000));
        // 提交/下一步（音频视频题需播完，用 submitSmart 统一处理）
        if (isAnsweringState()) await submitSmart();
        return 'done';
    }

    // ================= 听力图片填空（遗留题型） =================
    async function solveListenFill() {
        const inputs = $('.lib-textarea-container textarea, .img-blank-answer input');
        for (const el of inputs) { fill(el, rw()); await sleep(rnd(100, 250)); }
        await submitSmart();
        const ans = [];
        // 与 solveFill 统一：Key 后 span 优先，兜底 data-type
        $('.lib-edit-score.lib-edit-score-tb span.wy-lib-cs-key, .lib-edit-score span.wy-lib-cs-key').forEach(k => {
            const next = k.nextElementSibling;
            if (next) ans.push((next.textContent || '').trim());
        });
        if (!ans.length) {
            $('.lib-edit-score span[data-type="1"]').forEach(el => ans.push((el.textContent || '').trim()));
        }
        if (ans.length && await clickRetry()) {
            await sleep(rnd(500, 1200));
            const inputs2 = $('.lib-textarea-container textarea, .img-blank-answer input');
            for (let i = 0; i < inputs2.length; i++) { fill(inputs2[i], ans[i] || rw()); await sleep(rnd(100, 250)); }
            await sleep(rnd(300, 800));
            await submitSmart();
        }
        return 'done';
    }

    // ================= 练习页主流程 =================
    async function doExercise() {
        // 关闭可能的弹窗
        closeModals();
        const type = detectType();
        status('题型: ' + type);
        let result = 'unknown';
        try {
            switch (type) {
                case 'single': result = await solveChoice(false); break;
                case 'multiple': result = await solveChoice(true); break;
                case 'judge': result = await solveJudge(); break;
                case 'dropdown': result = await solveDropdown(); break;
                case 'fill': result = await solveFill(); break;
                case 'listen_repeat': result = await solveListenRepeat(); break;
                case 'oral': result = await solveOral(); break;
                case 'roleplay': result = await solveRoleplay(); break;
                case 'drag': result = await solveDrag(); break;
                case 'video': result = await solveVideo(); break;
                case 'listen_fill': result = await solveListenFill(); break;
                default: {
                    // 无题型组件：可能只有按钮（纯展示页/听力页），直接点下一步
                    if (isAnsweringState()) await clickSubmit();
                    else result = 'no-type';
                }
            }
        } catch (e) {
            status('错误: ' + e.message);
            result = 'error:' + e.message;
        }
        return result;
    }

    function closeModals() {
        // 关闭 antd 弹窗（自由模式提示等）
        $('.ant-modal:not(.ant-modal-confirm) .ant-modal-close').forEach(b => b.click());
        // 确认弹窗：仅自动确认无害文案；"系统繁忙"类反作弊弹窗不自动点（交给 detectBusy 冷却处理）
        $('.ant-modal-confirm .ant-btn-primary').forEach(b => {
            if (/^(知道了|好的|确定|继续|OK|关闭)$/i.test((b.textContent || '').trim())) b.click();
        });
    }

    // 轮询等待 URL path 变化（Angular 路由跳转可能较慢），返回是否切换成功
    async function waitUrlChange(from, timeoutMs) {
        const t0 = Date.now();
        while (Date.now() - t0 < timeoutMs) {
            await sleep(500);
            if (location.href.split('?')[0] !== from) return true;
        }
        return false;
    }

    // ================= 课程主页导航（入口：从主页进入练习页，右箭头接管后续全部翻页/跨任务） =================
    async function navigateFromHome() {
        const urlBefore = location.href.split('?')[0];
        // 若在课程列表页（studentcourse），先点进课程主页（注意：绑定在 .course-title 子级，.course-list-item 父级点击无效）
        if (/\/studentcourse/.test(location.pathname)) {
            const card = $1('.course-title');
            if (card) clickSeq(card);
            if (!await waitUrlChange(urlBefore, 10000)) {
                const card2 = $1('.course-title');
                if (card2) clickSeq(card2);
                if (!await waitUrlChange(urlBefore, 10000)) {
                    status('未进入课程主页，请在课程列表页手动点开课程');
                    return false;
                }
            }
        }
        // 点"继续学习"进入上次学习位置（右箭头会自动推进后续所有任务/单元，无需目录导航）
        const cont = $('.topBtn button, .course-top button, button.btn.ant-btn');
        for (const b of cont) {
            if ((b.textContent || '').includes('继续学习')) {
                click(b);
                await waitUrlChange(location.href.split('?')[0], 8000);
                if (isExercisePage()) return true;
                break;
            }
        }
        status('未进入练习页，请在课程页手动点开一个练习后点"开始刷课"');
        return false;
    }


    // ================= 练习页翻页（右箭头，全自动核心） =================
    // 右上角 .page-next 右箭头：JS 点击有效，自动跨任务/跨单元前进（实测 42/42 → 1/41 跨 Unit）
    // 注意：翻页会触发 record_for_detail 等 POST（限流约 1 次/秒），间隔必须 ≥4 秒
    async function clickNextArrow() {
        const arrows = $('.page-next');
        if (!arrows.length) return false;
        const next = arrows[arrows.length - 1]; // 最后一个 = 右箭头（tx_page_right）
        const st = getComputedStyle(next);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        const urlBefore = location.href.split('?')[0];
        click(next);
        await sleep(rnd(4000, 6000)); // 降频：翻页触发 POST 加载，间隔 4~6s 规避限流
        // 以 URL 变化判定翻页生效（比"箭头隐藏"可靠）；慢路由再轮询 8s 兑底
        if (location.href.split('?')[0] !== urlBefore) return true;
        const t0 = Date.now();
        while (Date.now() - t0 < 8000) {
            await sleep(500);
            if (location.href.split('?')[0] !== urlBefore) return true;
        }
        return false; // URL 未变化 → 视为最后一页/点击无效（调用方做 3 轮容错）
    }

    // ================= 主循环 =================
    let running = false;
    let timer = null;
    let noBtnRounds = 0; // 连续无翻页轮次（页面加载/最后一页确认计数）
    let roundCount = 0; // 总轮次（反作弊保护）
    let rateLimited = false; // 疑似触发频率限制（HTTP 530 / 系统繁忙）
    let invalidRounds = 0; // 脚本有效性检测：连续失效轮数
    let cooldownUntil = 0; // 限流冷却截止时间戳（实测冷却约 60s，取 90s 余量）
    const MAX_ROUNDS = 1000; // 右箭头模式轮次放宽（刷完整门课 300+ 页 + 提交重试余量）

    // 触发限流冷却：不停止，冷却 90 秒后自动继续（实测 530 冷却约 1 分钟）
    function enterCooldown(msg) {
        cooldownUntil = Date.now() + 90000;
        status(msg + '，冷却 90 秒后自动继续');
    }

    // 检测页面出现"系统繁忙"等反作弊拦截提示（HTTP 530 或业务提示）
    function detectBusy() {
        return !!Array.from(document.querySelectorAll('body *')).some(el =>
            el.children.length === 0 && /系统繁忙|频繁|操作失败|请稍后|访问过于|请求过快|530/.test(el.textContent || ''));
    }

    // 停止并提示（无未完成项/反作弊拦截等场景，避免无限空转）
    function stopRun(msg) {
        running = false;
        if (timer) clearTimeout(timer);
        const b = $1('#b6-start');
        if (b) b.textContent = '开始刷课';
        setBusy(false);
        if (msg) status(msg); // 空消息：保留调用方已设置的状态提示
    }

    async function doOneRound() {
        closeModals();
        // 限流冷却中：等待自动恢复（不停止）
        if (cooldownUntil > Date.now()) {
            const left = Math.ceil((cooldownUntil - Date.now()) / 1000);
            status('限流冷却中 ' + left + 's，稍后自动继续');
            return;
        }
        if (detectBusy()) { enterCooldown('检测到"系统繁忙"（限流拦截）'); return; }
        // 脚本有效性检测：连续 5 轮核心 DOM 全缺 → 站点改版 → 上报 issue + 停止
        if (isCourseHome() || isExercisePage()) {
            if (!checkScriptValidity()) {
                invalidRounds++;
                if (invalidRounds >= 10) {
                    const reported = await reportIssue('核心 DOM 探针连续 10 轮未命中');
                    stopRun('脚本可能已失效（站点结构不匹配），' + (reported ? '已自动上报 issue' : '请检查/更新脚本'));
                    return;
                }
                status('检测到页面结构异常（' + invalidRounds + '/10），等待确认...');
            } else {
                invalidRounds = 0;
            }
        }
        roundCount++;
        if (roundCount > MAX_ROUNDS) { stopRun('达到最大轮次保护(' + MAX_ROUNDS + ')，已停止'); return; }
        if (isExercisePage()) {
            if (isAnsweringState()) {
                // 有题可答：答题（AI/试错+提交）
                noBtnRounds = 0;
                await doExercise();
                if (rateLimited) { rateLimited = false; enterCooldown('提交疑似触发限流'); return; }
                // 提交后仍可作答（锁定/未生效）→ 翻页跳过（3 轮容错，防加载瞬间误停）
                if (isAnsweringState()) {
                    status('提交未生效，翻下一页');
                    if (!await clickNextArrow()) {
                        noBtnRounds++;
                        if (noBtnRounds >= 3) { noBtnRounds = 0; stopRun(); }
                    }
                }
                return;
            }
            // 已答/展示/无按钮状态：翻下一页（右箭头自动跨任务跨单元）
            status('翻下一页');
            if (!await clickNextArrow()) {
                // 无箭头/URL 未变：可能是页面渲染中（Angular 懒加载），连续 3 轮（约 30~45s）才判最后一页
                noBtnRounds++;
                if (noBtnRounds >= 3) { noBtnRounds = 0; stopRun('已到最后一页，全部完成'); }
                else status('未检测到下一页（' + noBtnRounds + '/3），等待后重试');
            }
            return;
        }
        if (isCourseHome()) {
            status('课程主页：进入任务');
            const ok = await navigateFromHome();
            if (!ok) stopRun(); // navigateFromHome 已设置具体状态
            return;
        }
        status('非课程页面');
    }

    async function loop() {
        if (!running) return;
        setBusy(true);
        try {
            await doOneRound();
        } catch (e) {
            status('循环错误: ' + e.message);
        }
        setBusy(false);
        if (running) timer = setTimeout(loop, rnd(8000, 12000)); // 降频：右箭头翻页模式，拉长循环间隔规避限流
    }

    // ================= 状态/UI =================
    let statusEl = null;
    function status(m) {
        if (statusEl) statusEl.textContent = m;
        try { console.log('[刷课]', m); } catch (e) {}
    }
    function setBusy(b) {
        const btns = $('#b6-root button');
        btns.forEach(btn => {
            if (btn.id === 'b6-start') return; // 保持停止按钮始终可点击
            btn.disabled = b;
            btn.style.opacity = b ? '0.6' : '1';
        });
    }

    function mkUI() {
        if ($1('#b6-root')) return;
        const root = document.createElement('div');
        root.id = 'b6-root';
        // 莱茵生命风格：冷白 + 墨蓝灰 + 钢蓝强调（无渐变、扁平、科研工程感）
        const css = document.createElement('style');
        css.textContent = [
            '#b6-root * { box-sizing: border-box; margin: 0; padding: 0; }',
            '#b6-root { font: 13px/1.7 "Microsoft YaHei", system-ui, sans-serif; }',
            '#b6-panel { position: fixed; top: 80px; right: 16px; width: 320px; background: #F4F6F8; border: 1px solid #CBD6E0; border-radius: 10px; box-shadow: 0 6px 20px rgba(43,58,73,.15); z-index: 2147483647; overflow: hidden; }',
            '#b6-hd { display: flex; align-items: center; gap: 8px; padding: 10px 12px; background: #33475C; color: #F0F4F7; cursor: move; user-select: none; }',
            '#b6-hex { width: 22px; height: 22px; flex: 0 0 22px; background: #7C93A8; clip-path: polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); display: flex; align-items: center; justify-content: center; font-size: 9px; font-weight: 700; color: #F4F7FA; }',
            '#b6-hd-title { font-size: 13.5px; font-weight: 600; letter-spacing: 1px; }',
            '#b6-hd-sub { font-size: 9px; opacity: .72; letter-spacing: 2px; }',
            '#b6-x { cursor: pointer; padding: 0 2px; font-size: 14px; color: #9FB4C6; }',
            '#b6-x:hover { color: #fff; }',
            '#b6-set-btn { cursor: pointer; padding: 2px 6px; font-size: 11px; border: 1px solid #7C93A8; border-radius: 4px; color: #D6E3EC; }',
            '#b6-set-btn:hover { background: #46607A; color: #fff; }',
            '#b6-guide-btn { cursor: pointer; padding: 0 5px; font-size: 13px; color: #D6E3EC; border: 1px solid #7C93A8; border-radius: 50%; }',
            '#b6-guide-btn:hover { background: #46607A; color: #fff; }',
            '#b6-reopen { position: fixed; top: 80px; right: 16px; width: 28px; height: 28px; background: #33475C; color: #F0F4F7; clip-path: polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); display: none; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; cursor: pointer; z-index: 2147483647; }',
            '#b6-reopen:hover { background: #46607A; }',
            '#b6-bd { padding: 12px; user-select: text; -webkit-user-select: text; }',
            '#b6-status { text-align: center; padding: 8px 10px; margin-bottom: 12px; background: #E8EDF3; border: 1px solid #D5DEE6; border-radius: 6px; font-size: 12px; font-weight: 600; color: #2B3A49; word-break: break-all; user-select: text; -webkit-user-select: text; }',
            '.b6-group { margin-bottom: 13px; }',
            '.b6-glabel { display: flex; align-items: center; gap: 5px; font-size: 10px; font-weight: 700; letter-spacing: 1.5px; color: #4A6A85; margin-bottom: 7px; text-transform: uppercase; user-select: none; }',
            '.b6-glabel::before { content: ""; width: 6px; height: 6px; background: #7C93A8; clip-path: polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); }',
            '.b6-btn { display: block; width: 100%; padding: 9px; border-radius: 6px; cursor: pointer; font-size: 13px; border: 1px solid; transition: all .15s; user-select: none; }',
            '#b6-start { background: #3D6B99; color: #fff; border-color: #3D6B99; font-weight: 600; margin-bottom: 6px; }',
            '#b6-start:hover { background: #33587E; }',
            '#b6-one, #b6-score, #b6-farm { background: #fff; color: #33587E; border-color: #CBD6E0; margin-bottom: 6px; }',
            '#b6-one:hover, #b6-score:hover, #b6-farm:hover { background: #E9EEF3; }',
            '#b6-score-out { margin-top: 6px; padding: 8px 9px; background: #F7F9FB; border: 1px dashed #CBD6E0; border-radius: 6px; font: 11.5px/1.6 Consolas,monospace; white-space: pre-wrap; word-break: break-all; color: #2B3A49; display: none; user-select: text; -webkit-user-select: text; }',
            '.b6-in { width: 100%; padding: 6px 8px; font-size: 12px; margin-bottom: 5px; border: 1px solid #D5DEE6; border-radius: 4px; background: #fff; color: #2B3A49; }',
            '.b6-in:focus { outline: none; border-color: #4A7BA6; }',
            '.b6-label { display: flex; align-items: center; gap: 4px; margin-bottom: 6px; font-size: 12px; color: #33587E; cursor: pointer; user-select: none; }',
            '.b6-sm-btn { padding: 6px; border-radius: 4px; cursor: pointer; font-size: 12px; border: 1px solid #CBD6E0; background: #fff; color: #33587E; user-select: none; }',
            '.b6-sm-btn:hover { background: #E9EEF3; }',
            '.b6-row { display: flex; gap: 4px; }'
        ].join('\n');
        root.appendChild(css);

        const panel = document.createElement('div');
        panel.id = 'b6-panel';
        panel.innerHTML =
            '<div id="b6-hd">' +
            '  <div id="b6-hex">R</div>' +
            '  <div style="flex:1">' +
            '    <div id="b6-hd-title">TSH AUTO STUDY</div>' +
            '    <div id="b6-hd-sub">自动刷课</div>' +
            '  </div>' +
            '  <div id="b6-guide-btn" title="使用引导">?</div>' +
            '  <div id="b6-set-btn" title="设置">设置</div>' +
            '  <div id="b6-x">&times;</div>' +
            '</div>' +
            '<div id="b6-bd">' +
            '  <div id="b6-status">就绪</div>' +
            '  <div class="b6-group">' +
            '    <div class="b6-glabel">Operation · 执行</div>' +
            '    <button id="b6-start" class="b6-btn">开始刷课</button>' +
            '    <button id="b6-one" class="b6-btn">做一题</button>' +
            '  </div>' +
            '  <div class="b6-group">' +
            '    <div class="b6-glabel">Data · 数据</div>' +
            '    <button id="b6-score" class="b6-btn">查成绩</button>' +
            '    <button id="b6-farm" class="b6-btn">刷学习时长</button>' +
            '    <pre id="b6-score-out"></pre>' +
            '  </div>' +
            '</div>';
        root.appendChild(panel);

        const reopenBtn = document.createElement('div');
        reopenBtn.id = 'b6-reopen';
        reopenBtn.setAttribute('title', '展开面板');
        reopenBtn.textContent = 'R';
        root.appendChild(reopenBtn);

        // 独立设置面板（从主面板"设置"按钮打开）
        const sp = document.createElement('div');
        sp.id = 'b6-settings';
        sp.style.cssText = 'position:fixed;top:80px;right:350px;width:320px;background:#F4F6F8;border:1px solid #CBD6E0;border-radius:10px;box-shadow:0 6px 20px rgba(43,58,73,.15);z-index:2147483647;overflow:hidden;display:none';
        sp.innerHTML =
            '<div id="b6-s-hd" style="display:flex;align-items:center;gap:8px;padding:10px 12px;background:#33475C;color:#F0F4F7;cursor:move;user-select:none">' +
            '  <div style="flex:1;font-size:13.5px;font-weight:600;letter-spacing:1px">CONFIG · 设置</div>' +
            '  <div id="b6-s-x" style="cursor:pointer;padding:0 2px;font-size:14px;color:#9FB4C6">&times;</div>' +
            '</div>' +
            '<div style="padding:12px">' +
            '  <div class="b6-glabel">AI · 答题引擎</div>' +
            '  <label class="b6-label"><input type="checkbox" id="b6-ai-en" style="margin:0"> 启用 AI 答题</label>' +
            '  <input id="b6-ai-url" class="b6-in" placeholder="API Base URL（如 deepseek v1）">' +
            '  <input id="b6-ai-key" class="b6-in" type="password" placeholder="API Key">' +
            '  <input id="b6-ai-model" class="b6-in" placeholder="模型名（如 deepseek-chat）">' +
            '  <button id="b6-ai-save" class="b6-sm-btn" style="width:100%">保存 AI 设置</button>' +
            '  <div class="b6-glabel" style="margin-top:12px">Report · 失效上报</div>' +
            '  <div id="b6-rp-auth" style="display:none">' +
            '    <p style="font-size:12px;color:#7A8EA0;margin-bottom:6px">失效自动上报未授权（默认关闭）。</p>' +
            '    <button id="b6-rp-consent" class="b6-sm-btn" style="width:100%">查看知情同意书并授权</button>' +
            '  </div>' +
            '  <div id="b6-rp-form" style="display:none">' +
            '    <label class="b6-label"><input type="checkbox" id="b6-rp-en" style="margin:0"> 失效自动上报 issue</label>' +
            '    <input id="b6-rp-owner" class="b6-in" placeholder="GitHub 用户名">' +
            '    <input id="b6-rp-repo" class="b6-in" placeholder="仓库名">' +
            '    <input id="b6-rp-token" class="b6-in" type="password" placeholder="GitHub Token（Issues: write）">' +
            '    <div class="b6-row">' +
            '      <button id="b6-rp-save" class="b6-sm-btn" style="flex:1">保存设置</button>' +
            '      <button id="b6-rp-test" class="b6-sm-btn" style="flex:1;color:#B3544B">发测试 issue</button>' +
            '    </div>' +
            '  </div>' +
            '</div>';
        root.appendChild(sp);
        document.body.appendChild(root);

        // 元素引用
        const hd = $1('#b6-hd'), xb = $1('#b6-x');
        const setBtn = $1('#b6-set-btn'), sPanel = $1('#b6-settings'), sX = $1('#b6-s-x');
        statusEl = $1('#b6-status');
        const startBtn = $1('#b6-start'), oneBtn = $1('#b6-one');
        const scoreBtn = $1('#b6-score'), farmBtn = $1('#b6-farm'), scoreOut = $1('#b6-score-out');

        // 拖动
        const mkDrag = (handle, target) => {
            let dragging = false, dx = 0, dy = 0, px = 0, py = 0;
            handle.addEventListener('pointerdown', e => {
                dragging = true; dx = e.clientX; dy = e.clientY;
                px = target.offsetLeft; py = target.offsetTop;
                e.preventDefault();
            });
            document.addEventListener('pointermove', e => {
                if (!dragging) return;
                target.style.left = (px + e.clientX - dx) + 'px';
                target.style.top = (py + e.clientY - dy) + 'px';
                target.style.right = 'auto';
            });
            document.addEventListener('pointerup', () => { dragging = false; });
        };
        mkDrag(hd, panel);
        mkDrag($1('#b6-s-hd'), sPanel);

        startBtn.addEventListener('click', () => {
            if (running) {
                running = false; if (timer) clearTimeout(timer);
                if (studyTimer) stopStudyFarm();
                startBtn.textContent = '开始刷课';
                status('已停止');
            } else {
                running = true;
                roundCount = 0;
                rateLimited = false;
                cooldownUntil = 0;
                startBtn.textContent = '停止';
                status('运行中');
                loop();
            }
        });
        oneBtn.addEventListener('click', async () => {
            status('执行...');
            await doOneRound();
            status('完成');
        });
        xb.addEventListener('click', () => { if (studyTimer) stopStudyFarm(); panel.style.display = 'none'; $1('#b6-reopen').style.display = 'flex'; });
        $1('#b6-reopen').addEventListener('click', () => {
            $1('#b6-reopen').style.display = 'none';
            panel.style.display = 'block';
        });
        // 设置面板：打开/关闭 + 拖动
        setBtn.addEventListener('click', () => {
            sPanel.style.display = sPanel.style.display === 'none' ? 'block' : 'none';
        });
        sX.addEventListener('click', () => { sPanel.style.display = 'none'; });
        // 上报授权入口：重新弹出知情同意书
        $1('#b6-rp-consent').addEventListener('click', () => showConsentModal(true));
        // 使用引导入口
        $1('#b6-guide-btn').addEventListener('click', () => showGuide());

        // 查成绩（POST 有频率限制：点击后冷却 3 秒，防止连续查询触发 HTTP 530 反作弊拦截）
        let scoreCooldown = false;
        scoreBtn.addEventListener('click', async () => {
            if (scoreCooldown) { status('查询冷却中，请稍候...'); return; }
            scoreCooldown = true;
            scoreBtn.disabled = true;
            scoreBtn.style.opacity = '0.6';
            status('查询中...');
            const data = await fetchScore();
            scoreOut.textContent = formatScore(data);
            scoreOut.style.display = 'block';
            status(data && data.blocked ? '触发频率限制，已停止查询' : '成绩查询完成');
            setTimeout(() => { scoreCooldown = false; scoreBtn.disabled = false; scoreBtn.style.opacity = '1'; }, 3000);
        });
        // 刷学习时长（挂机累计；后端按真实时间节奏去重，无法加速）
        farmBtn.addEventListener('click', () => {
            if (studyTimer) {
                stopStudyFarm();
                farmBtn.textContent = '刷学习时长';
                farmBtn.style.background = '#fff';
            } else {
                if (!isExercisePage()) { status('请先进入练习页再刷时长'); return; }
                startStudyFarm();
                farmBtn.textContent = '停止刷时长';
                farmBtn.style.background = '#E9EEF3';
            }
        });

        // AI 设置：加载 + 保存
        loadAiConfig();
        $1('#b6-ai-en').checked = aiConfig.enabled;
        $1('#b6-ai-url').value = aiConfig.baseUrl;
        $1('#b6-ai-key').value = aiConfig.apiKey;
        $1('#b6-ai-model').value = aiConfig.model;
        $1('#b6-ai-save').addEventListener('click', () => {
            aiConfig.enabled = $1('#b6-ai-en').checked;
            aiConfig.baseUrl = $1('#b6-ai-url').value.trim();
            aiConfig.apiKey = $1('#b6-ai-key').value.trim();
            aiConfig.model = $1('#b6-ai-model').value.trim();
            saveAiConfig();
            status('AI 设置已保存' + (aiConfig.enabled ? '（已启用）' : '（未启用）'));
        });

        // 失效上报设置：加载 + 保存 + 测试（上报区显隐由知情同意书授权控制，默认不允许）
        loadReportConfig();
        syncReportArea();
        $1('#b6-rp-en').checked = reportConfig.enabled;
        $1('#b6-rp-owner').value = reportConfig.owner;
        $1('#b6-rp-repo').value = reportConfig.repo;
        $1('#b6-rp-token').value = reportConfig.token;
        $1('#b6-rp-save').addEventListener('click', () => {
            reportConfig.enabled = $1('#b6-rp-en').checked;
            reportConfig.owner = $1('#b6-rp-owner').value.trim();
            reportConfig.repo = $1('#b6-rp-repo').value.trim();
            reportConfig.token = $1('#b6-rp-token').value.trim();
            saveReportConfig();
            status('失效上报设置已保存' + (reportConfig.enabled ? '（已启用）' : '（未启用）'));
        });
        $1('#b6-rp-test').addEventListener('click', async () => {
            reportConfig.enabled = $1('#b6-rp-en').checked;
            reportConfig.owner = $1('#b6-rp-owner').value.trim();
            reportConfig.repo = $1('#b6-rp-repo').value.trim();
            reportConfig.token = $1('#b6-rp-token').value.trim();
            saveReportConfig();
            status('发送测试 issue...');
            const ok = await reportIssue('手动测试上报', true);
            status(ok ? '测试 issue 已发送' : '测试失败（检查 owner/repo/token 权限）');
        });

        // 首次启用：未按当前版本同意书授权则弹知情同意书（引导在其关闭后弹出）；已授权用户直接看引导
        if (reportConfig.consent !== true || reportConfig.consentVersion !== '1.0') {
            showConsentModal();
        } else {
            maybeShowGuide();
        }
    }

    setTimeout(mkUI, 1500);

}

// ============================================================================
// 双引擎分发器
// ============================================================================
//
// 本站点是双轨运行：/legacy/ 为 Angular 旧站，/course_center/ 为 Vue3 新版。
// 登录时由统一认证中心按账号属性分流，因此不同用户看到的是两套完全不同的前端。
//
// 本脚本同时内置两套引擎，按当前路径只启动其中一套：
//   - 新版引擎 → /course_center/
//   - 旧站引擎 → /legacy/
//
// 两个引擎各自包在独立 function 内，作用域完全隔离，因此 ~20 处同名符号
// （detectType / doOneRound / mkUI / click / status 等）不会互相覆盖。
// 存储键保持共用：两版的 aiConfig / reportConfig 结构完全一致，属共享配置。

(function () {
    'use strict';

    var path = location.pathname;

    // 新版：整个 /course_center/ 命名空间（含 reader 与课程中心各页）。
    // 不能只匹配 /course_center/reader/ —— 用户进入章节前的过渡页同属新版，
    // 引擎应在这些页面就绪并在进入章节后接管。
    var isNewSite = /^\/course_center\//i.test(path);

    // 旧站：/legacy/ 前缀。同时兼顾 /legacy 无尾斜杠的边界情况。
    var isLegacySite = /^\/legacy(\/|$|\?)/.test(path);

    // 供排错使用：在 Console 里执行 window.__TSH_BRUSH__ 可查看状态
    globalThis.__TSH_BRUSH__ = {
        version: '2.4.0-fix',
        engine: isNewSite ? 'new' : (isLegacySite ? 'legacy' : 'idle'),
        path: path
    };

    if (isNewSite) {
        try { console.log('[刷课] 检测到新版站点，启动新版引擎 v2.4.0-fix'); } catch (e) {}
        __TSH_NEW_ENGINE__();
        return;
    }

    if (isLegacySite) {
        try { console.log('[刷课] 检测到旧站 /legacy/，启动旧站引擎 v2.4.0-fix'); } catch (e) {}
        __TSH_OLD_ENGINE__();
        return;
    }

    try { console.log('[刷课] 非教材/课程页面，脚本待命（进入阅读器后自动启用）'); } catch (e) {}
})();
