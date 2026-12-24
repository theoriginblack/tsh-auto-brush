/**
 * 审计必须修复项（#1 ~ #8）回归测试。
 * 运行：node test/must-fix.test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { buildPage, makeEnv, loadScript, makeEl, SCRIPT } = require('./harness');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '\n      → ' + JSON.stringify(extra) : '')); }
}

const COURSE_ID = '2095675591799939073';
const READER_URL = 'https://www.tsinghuaelt.com/course_center/reader/student_course/' + COURSE_ID
  + '?catalogId=13049&contentId=23878';
const BUILT = fs.readFileSync(SCRIPT, 'utf8');

function fastTimers(win) {
  const orig = win.setTimeout;
  win.setTimeout = (fn) => orig(fn, 0);
}

function makeRadioCard(qid, optionVals) {
  const card = makeEl('div', 'exercise-item');
  card.dataset.questionId = String(qid);
  const ec = makeEl('div', 'exercise-content');
  const ev = makeEl('div', 'exercise-view');
  const rg = makeEl('div', 'ant-radio-group');
  const inputs = [];
  optionVals.forEach(val => {
    const lbl = makeEl('label', 'ant-radio-wrapper');
    const inp = makeEl('input', '');
    inp.attrs.type = 'radio';
    inp.value = String(val);
    inp.attrs.value = String(val);
    inp.checked = false;
    inp.click = () => {
      inputs.forEach(x => { x.checked = false; });
      inp.checked = true;
    };
    lbl.appendChild(inp);
    rg.appendChild(lbl);
    inputs.push(inp);
  });
  ev.appendChild(rg);
  ec.appendChild(ev);
  card.appendChild(ec);
  return { card, inputs };
}

function makeEssayCard(qid) {
  const card = makeEl('div', 'exercise-item');
  card.dataset.questionId = String(qid);
  const ec = makeEl('div', 'exercise-content');
  const ev = makeEl('div', 'exercise-view');
  const ta = makeEl('textarea', '');
  ta.value = '';
  ev.appendChild(ta);
  ec.appendChild(ev);
  card.appendChild(ec);
  return { card, ta };
}

(async function main() {
  console.log('\n=== 必须修复项（#1 ~ #8）回归测试 ===\n');

  // ---------- #1: retryUntilAnswer 在查看态点 Retry 后保留已答对题与 AI 主观题 ----------
  console.log('[#1] 试错轮询点 Retry 保留已答对客观题与 AI 主观题答案');
  {
    const page = buildPage();
    const list = page.item1.parentElement;
    const c1 = makeRadioCard(9101, ['0', '1']);
    const c2 = makeRadioCard(9102, ['0', '1']);
    const c3 = makeEssayCard(9103);
    list.children = [c1.card, c2.card, c3.card];

    // 初始为查看态：Retry 按钮可见，单选与文本禁用
    page.submitBtn.textContent = 'Retry';
    c1.inputs.forEach(i => { i.disabled = true; });
    c2.inputs.forEach(i => { i.disabled = true; });
    c3.ta.disabled = true;

    const submissions = [];
    let echoCalls = 0;

    const origDisp = page.submitBtn.dispatchEvent.bind(page.submitBtn);
    page.submitBtn.dispatchEvent = (e) => {
      if (e && e.type === 'click') {
        if (page.submitBtn.textContent === 'Retry') {
          // 站点点 Retry 后清空 DOM 并解锁输入
          c1.inputs.forEach(i => { i.disabled = false; i.checked = false; });
          c2.inputs.forEach(i => { i.disabled = false; i.checked = false; });
          c3.ta.disabled = false;
          c3.ta.value = '';
          page.submitBtn.textContent = 'Submit';
        } else if (page.submitBtn.textContent === 'Submit') {
          const picked1 = (c1.inputs.find(i => i.checked) || {}).value || '';
          const picked2 = (c2.inputs.find(i => i.checked) || {}).value || '';
          const essay3 = c3.ta.value;
          submissions.push({ q1: picked1, q2: picked2, q3: essay3 });
          c1.inputs.forEach(i => { i.disabled = true; });
          c2.inputs.forEach(i => { i.disabled = true; });
          c3.ta.disabled = true;
          page.submitBtn.textContent = 'Retry';
        }
      }
      return origDisp(e);
    };

    const win = makeEnv(page, READER_URL, async (url) => {
      const u = String(url);
      if (u.includes('/question/echo/content/')) {
        echoCalls++;
        const revealed = echoCalls >= 2;
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200,
            data: {
              answerCount: echoCalls,
              questionVOList: [
                { id: 9101, type: 'choice_single', obSub: 'ob', children: [] },
                { id: 9102, type: 'choice_single', obSub: 'ob', children: [] },
                { id: 9103, type: 'essay_writing', obSub: 'sub', children: [] }
              ],
              questionAnswerItemVOList: [
                { questionId: 9101, answer: revealed ? '1' : '', userAnswer: '0', answerStatus: 2 },
                { questionId: 9102, answer: '', userAnswer: '1', answerStatus: 1 },
                { questionId: 9103, answer: '', userAnswer: JSON.stringify({ answer: 'My AI Essay Answer', annex: [] }), answerStatus: -1 }
              ]
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, data: {} }) };
    });
    fastTimers(win);
    const T = await loadScript(win);
    const data = await T.loadCurrentExercise();
    const got = await T.retryUntilAnswer(T.parseReaderRoute(), data.questionVOList, 3);

    ok('试错成功闭环返回 true', got === true, got);
    ok('共发生 2 次提交（1 次试错 + 1 次官方答案回填）', submissions.length === 2, submissions);
    ok('试错轮未覆写已答对题 q2（保持 1）与 AI 主观题 q3',
      submissions[0] && submissions[0].q2 === '1' && submissions[0].q3 === 'My AI Essay Answer',
      submissions[0]);
    ok('最终回填提交同时含 q1 官方答案(1)、q2 已答对答案(1) 与 q3 AI 答案',
      submissions[1] && submissions[1].q1 === '1' && submissions[1].q2 === '1' && submissions[1].q3 === 'My AI Essay Answer',
      submissions[1]);
  }

  // ---------- #7: redoList 混合节点击 Retry 后还原主观题 DOM，不撞前端空提交门禁 ----------
  console.log('\n[#7] 重做错题（redoList）混合节保留主观题 DOM 不撞提交门禁');
  {
    const page = buildPage();
    const list = page.item1.parentElement;
    const c1 = makeRadioCard(9201, ['0', '1']);
    const c2 = makeEssayCard(9202);
    list.children = [c1.card, c2.card];

    page.submitBtn.textContent = 'Retry';
    c1.inputs.forEach(i => { i.disabled = true; });
    c2.ta.disabled = true;

    let finalSub = null;
    let gateBlocked = false;
    const origDisp = page.submitBtn.dispatchEvent.bind(page.submitBtn);
    page.submitBtn.dispatchEvent = (e) => {
      if (e && e.type === 'click') {
        if (page.submitBtn.textContent === 'Retry') {
          c1.inputs.forEach(i => { i.disabled = false; i.checked = false; });
          c2.ta.disabled = false;
          c2.ta.value = '';
          page.submitBtn.textContent = 'Submit';
        } else if (page.submitBtn.textContent === 'Submit') {
          const picked1 = (c1.inputs.find(i => i.checked) || {}).value || '';
          const essay2 = c2.ta.value.trim();
          if (!picked1 || !essay2) {
            gateBlocked = true;
            const err = makeEl('div', 'ant-message-error');
            err.textContent = '请完成所有习题后再提交';
            page.doc.body.appendChild(err);
          } else {
            finalSub = { q1: picked1, q2: essay2 };
            page.submitBtn.textContent = 'Retry';
          }
        }
      }
      return origDisp(e);
    };

    const win = makeEnv(page, READER_URL, async (url) => {
      const u = String(url);
      if (u.includes('/detail')) {
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { learnMode: 1, errorNumShow: 3 } }) };
      }
      if (u.includes('/question/echo/content/')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200,
            data: {
              answerCount: 3,
              questionVOList: [
                { id: 9201, type: 'choice_single', obSub: 'ob', children: [] },
                { id: 9202, type: 'essay_writing', obSub: 'sub', children: [] }
              ],
              questionAnswerItemVOList: [
                { questionId: 9201, answer: '1', userAnswer: '0', answerStatus: 2 },
                { questionId: 9202, answer: '', userAnswer: JSON.stringify({ answer: 'Preserved Essay', annex: [] }), answerStatus: -1 }
              ]
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, data: {} }) };
    });
    fastTimers(win);
    const T = await loadScript(win);
    const res = await T.doOneRound();

    ok('重做混合节顺利完成返回 done', res === 'done', res);
    ok('未触发前端空提交门禁', gateBlocked === false);
    ok('重做提交包含 q1 官方答案(1) 且还原了 q2 主观题内容',
      !!(finalSub && finalSub.q1 === '1' && finalSub.q2 === 'Preserved Essay'), finalSub);
  }

  // ---------- #2: #b6-one 遇到 stopRun 后不锁死 #b6-start ----------
  console.log('\n[#2] 做一轮遇到 stopRun 后不锁死开始刷课按钮');
  {
    const page = buildPage();
    const win = makeEnv(page, READER_URL, async (url) => {
      const u = String(url);
      if (u.includes('/detail')) {
        // errorNumShow 缺失 -> 跳过试错 -> 有未作答题触发 stopRun
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { learnMode: 1, errorNumShow: 0 } }) };
      }
      if (u.includes('/question/echo/content/')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200,
            data: {
              answerCount: 0,
              questionVOList: [{ id: 9301, type: 'choice_single', obSub: 'ob', doRecord: '', children: [] }],
              questionAnswerItemVOList: []
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, data: {} }) };
    });
    const origST = win.setTimeout;
    win.setTimeout = (fn) => origST(fn, 0);
    const T = await loadScript(win);
    T.mkUI();

    const oneBtn = page.doc.querySelector('#b6-one');
    const startBtn = page.doc.querySelector('#b6-start');
    const statusEl = page.doc.querySelector('#b6-status');

    oneBtn.click();
    await new Promise(r => setTimeout(r, 80));
    ok('做一轮触发了 stopRun 停止提示', /仍有 1 题无法作答/.test(statusEl.textContent), statusEl.textContent);

    startBtn.click();
    await new Promise(r => setTimeout(r, 40));
    const blockedMsg = /单轮任务执行中/.test(statusEl.textContent);
    ok('之后点击开始刷课未被 oneBusy 死锁', !blockedMsg, statusEl.textContent);
    T.stopRun('测试结束');
  }

  // ---------- #4: handleMediaContent 自动播放拦截提示 + 跳过限次媒体 ----------
  console.log('\n[#4] handleMediaContent 自动播放拦截提示与限次媒体跳过');
  {
    const doc = makeEl('html', '');
    const body = makeEl('body', '');
    doc.appendChild(body);
    const reader = makeEl('div', 'textbook-preview-content');
    body.appendChild(reader);
    const item = makeEl('div', 'content-item');
    item.setAttribute('data-content-id', '23878');
    const audio = makeEl('audio');
    audio.duration = 100;
    audio.currentTime = 0;
    audio.paused = true;
    audio.ended = false;
    audio.play = () => Promise.reject(new Error('NotAllowedError'));
    item.appendChild(audio);
    reader.appendChild(item);
    doc.body = body;

    const logs = [];
    const win = makeEnv({ doc, reader }, READER_URL, async () => ({ ok: true, status: 200, json: async () => ({ code: 200, data: null }) }));
    win.console = { log: (...a) => logs.push(a.join(' ')), warn() {}, error() {} };
    const T = await loadScript(win);
    T.setPlaybackConfig({ autoPlayMedia: true, rate: 1.5 });

    const rBlocked = await T.handleMediaContent({ bizId: COURSE_ID, contentType: 2, catalogId: 13049, contentId: 23878 });
    ok('自动播放被拒时返回 wait', rBlocked === 'wait', rBlocked);
    ok('首次调用即输出「自动播放被拦截，请点一下页面」提示',
      logs.some(l => l.includes('自动播放被拦截，请点一下页面')), logs);

    // 受限播放次数媒体（考试/作业）：不调用 play() 且返回 null
    const doc2 = makeEl('html', '');
    const body2 = makeEl('body', '');
    doc2.appendChild(body2);
    const reader2 = makeEl('div', 'textbook-preview-content');
    body2.appendChild(reader2);
    const item2 = makeEl('div', 'content-item');
    item2.setAttribute('data-content-id', '23878');
    const resItem = makeEl('div', 'res-item');
    const limitedAudio = makeEl('audio');
    limitedAudio.duration = 60;
    limitedAudio.currentTime = 0;
    limitedAudio.paused = true;
    let playCalled = 0;
    limitedAudio.play = () => { playCalled++; return Promise.resolve(); };
    const playCountBadge = makeEl('span', 'zty-play-count');
    playCountBadge.textContent = '剩余 2 次';
    resItem.appendChild(limitedAudio);
    resItem.appendChild(playCountBadge);
    item2.appendChild(resItem);
    reader2.appendChild(item2);
    doc2.body = body2;

    const win2 = makeEnv({ doc: doc2, reader: reader2 }, READER_URL, async () => ({ ok: true, status: 200, json: async () => ({ code: 200, data: null }) }));
    const T2 = await loadScript(win2);
    T2.setPlaybackConfig({ autoPlayMedia: true, rate: 2 });
    ok('isLimitedMedia 正确识别 .zty-play-count 受限媒体', T2.isLimitedMedia(limitedAudio) === true);
    const rLim = await T2.handleMediaContent({ bizId: COURSE_ID, contentType: 2, catalogId: 13049, contentId: 23878 });
    ok('受限媒体跳过自动播放（返回 null 且未调用 play）', rLim === null && playCalled === 0, { rLim, playCalled });
  }

  // ---------- #5: 同目录中间项启动，推进两节（含跳过非习题项）后不倒跳回起始项之前 ----------
  console.log('\n[#5] 同目录中间项启动，autoAdvance 真实推进不倒跳回前项');
  {
    const catResp = {
      code: 200,
      data: [
        { id: 13052, title: 'Sec A', progress: 0, children: [] },
        { id: 13053, title: 'Sec B', progress: 0, children: [] }
      ]
    };
    const makeAutoEnv = (url, contents) => {
      const page = buildPage();
      const win = makeEnv(page, url, async (u) => {
        const s = String(u);
        if (s.includes('/catalog/list/with/progress')) return { ok: true, status: 200, json: async () => catResp };
        const m = s.match(/\/content\/(\d+)\/list/);
        if (m) return { ok: true, status: 200, json: async () => contents[m[1]] || { code: 200, data: [] } };
        if (s.includes('/question/echo/content/')) {
          return { ok: true, status: 200, json: async () => ({ code: 200, data: { answerCount: 0, questionVOList: [], questionAnswerItemVOList: [] } }) };
        }
        return { ok: true, status: 200, json: async () => ({ code: 200, data: {} }) };
      });
      fastTimers(win);
      return { page, win };
    };

    // 场景 A：同目录 [23878(习题), 23879(当前), 23880(可跳过文本)]，从 23879 启动
    // 旧实现跳过 23880 时清空 startContentId=null，会倒跳回 23878
    const urlMid = 'https://www.tsinghuaelt.com/course_center/reader/student_course/' + COURSE_ID
      + '?catalogId=13052&contentId=23879';
    const envA = makeAutoEnv(urlMid, {
      '13052': { code: 200, data: [{ id: 23878, type: 14 }, { id: 23879, type: 14 }, { id: 23880, type: 4 }] },
      '13053': { code: 200, data: [{ id: 23882, type: 14 }] }
    });
    const TA = await loadScript(envA.win);
    TA.mkUI();
    envA.page.doc.querySelector('#b6-start').click();
    await new Promise(r => setTimeout(r, 80));
    TA.stopRun('测试结束');
    ok('跳过同目录尾部文本项 23880 后前进到 13053/23882（未倒跳回 23878）',
      /catalogId=13053&contentId=23882/.test(envA.win.location.href),
      envA.win.location.href);

    // 场景 B：同目录连续三道习题 [23878, 23879(当前), 23880]，先推进到 23880 再推进到 13053/23882
    const contentsB = {
      '13052': { code: 200, data: [{ id: 23878, type: 14 }, { id: 23879, type: 14 }, { id: 23880, type: 14 }] },
      '13053': { code: 200, data: [{ id: 23882, type: 14 }] }
    };
    const envB1 = makeAutoEnv(urlMid, contentsB);
    const TB1 = await loadScript(envB1.win);
    TB1.mkUI();
    envB1.page.doc.querySelector('#b6-start').click();
    await new Promise(r => setTimeout(r, 80));
    const stAfterStep1 = TB1.getAutoRun();
    TB1.stopRun('测试结束');
    ok('第一步前进到 23880 且持久化保留 startContentId=23880',
      /catalogId=13052&contentId=23880/.test(envB1.win.location.href) && stAfterStep1 && stAfterStep1.startContentId === 23880,
      { href: envB1.win.location.href, st: stAfterStep1 });

    // 模拟整页跳转到 23880 后继续推进（保留第 1 步写入的 autoRun 状态）
    const envB2 = makeAutoEnv(envB1.win.location.href, contentsB);
    envB2.win.localStorage.setItem(TB1.AUTO_RUN_KEY, JSON.stringify(stAfterStep1));
    const TB2 = await loadScript(envB2.win);
    await new Promise(r => setTimeout(r, 80));
    TB2.stopRun('测试结束');
    ok('第二步从 23880 继续推进到 13053/23882（未倒跳回 23878）',
      /catalogId=13053&contentId=23882/.test(envB2.win.location.href),
      envB2.win.location.href);
  }

  // ---------- #6: reportIssue 脱敏自检输出、测试不撞 24h 去重、知情同意弹弹窗 ----------
  console.log('\n[#6] 失效上报脱敏课程 ID、测试免 24h 锁、知情同意书真实弹窗');
  {
    const page = buildPage();
    const sentIssues = [];
    const win = makeEnv(page, READER_URL, async () => ({
      ok: true, status: 200,
      json: async () => ({ code: 200, data: { questionVOList: [], questionAnswerItemVOList: [], answerCount: 0 } })
    }));
    win.GM_xmlhttpRequest = (opts) => {
      sentIssues.push({ url: opts.url, body: JSON.parse(opts.data) });
      opts.onload({ status: 201, responseText: '{"id":1}' });
    };
    const origST = win.setTimeout;
    win.setTimeout = (fn) => origST(fn, 0);
    const T = await loadScript(win);
    T.mkUI();

    // 点击「查看知情同意书并授权」必须弹出 #b6-consent，而不是静默置 consent=true
    const consentBtn = page.doc.querySelector('#b6-rp-consent');
    consentBtn.click();
    const modal = page.doc.querySelector('#b6-consent');
    ok('点击知情同意书按钮弹出 #b6-consent 弹窗', !!modal);
    ok('点击同意前 consent 仍未授权', T.reportConfig.consent !== true, T.reportConfig.consent);
    page.doc.querySelector('#b6-consent-yes').click();
    ok('点击弹窗「同意并继续」后 consent=true 且弹窗移除',
      T.reportConfig.consent === true && !page.doc.querySelector('#b6-consent'));

    // 配置并发送测试 issue（连续 2 次）+ 正式 issue（第 1 次成功，第 2 次 24h 去重）
    T.reportConfig.enabled = true;
    T.reportConfig.owner = 'test-owner';
    T.reportConfig.repo = 'test-repo';
    T.reportConfig.token = 'ghp_fake';

    const t1 = await T.reportIssue('手动测试1', true);
    const t2 = await T.reportIssue('手动测试2', true);
    ok('测试 issue 连续发送不受 24h 去重阻断', t1 === true && t2 === true, { t1, t2 });
    ok('测试 issue 不污染 lastReport', T.reportConfig.lastReport === 0, T.reportConfig.lastReport);

    const bodyStr = sentIssues[0] && sentIssues[0].body && sentIssues[0].body.body || '';
    ok('上报正文不含未打码的课程 bizId / catalogId / contentId',
      !bodyStr.includes(COURSE_ID) && !bodyStr.includes('13049') && !bodyStr.includes('23878'),
      bodyStr.slice(0, 400));
    ok('上报正文保留脱敏占位符 {bizId}', bodyStr.includes('{bizId}'));

    const real1 = await T.reportIssue('真实失效1', false);
    const real2 = await T.reportIssue('真实失效2', false);
    ok('正式自动上报首次成功、24h 内第二次去重跳过', real1 === true && real2 === false, { real1, real2 });
  }

  // ---------- #8: 超过 250 条 Resource Timing 仍能感知 SPA 切章与提交请求 ----------
  console.log('\n[#8] Resource Timing 缓冲清理 + PerformanceObserver 突破 250 条上限');
  {
    const perfEntries = [];
    for (let i = 0; i < 210; i++) {
      perfEntries.push({ name: 'https://www.tsinghuaelt.com/static/img_' + i + '.png' });
    }
    let clearedCount = 0;
    let observerCb = null;
    const win = makeEnv(buildPage(), READER_URL, async () => ({ ok: true, status: 200, json: async () => ({ code: 200, data: {} }) }));
    win.performance = {
      getEntriesByType: (t) => (t === 'resource' ? perfEntries : []),
      clearResourceTimings: () => { clearedCount++; perfEntries.length = 0; },
      setResourceTimingBufferSize: () => {}
    };
    win.PerformanceObserver = class {
      constructor(cb) { observerCb = cb; }
      observe() {}
    };
    const T = await loadScript(win);

    // 触发扫描 210 条 -> 应清空缓冲区避免卡在 250 上限
    T.parseReaderRoute();
    ok('超过 200 条资源记录时主动清理缓冲区防满溢', clearedCount >= 1 && perfEntries.length === 0, { clearedCount, len: perfEntries.length });

    // 通过 PerformanceObserver 推送新 SPA 切章请求（即便缓冲区不再增长也能捕获）
    ok('已注册 PerformanceObserver 监听 resource', typeof observerCb === 'function');
    observerCb({
      getEntries: () => [{ name: 'https://zhjyapi.tsinghuaelt.com/elt-user/question/echo/content/88991/answer?content_type=2' }]
    });
    const rObs = T.parseReaderRoute();
    ok('PerformanceObserver 捕获到 SPA 新章节 contentId(88991)', !!(rObs && rObs.contentId === 88991), rObs);
  }

  // ---------- #3: 旧站引擎沙箱兼容（unsafeWindow）、密钥隔离、#b6-reopen 移出面板与停止按钮不被禁用 ----------
  console.log('\n[#3] 旧站引擎沙箱兼容、密钥 GM_* 隔离与面板修复');
  {
    ok('构建产物声明 @grant unsafeWindow', /@grant\s+unsafeWindow/.test(BUILT));

    const doc = makeEl('html', '');
    const body = makeEl('body', '');
    doc.appendChild(body);
    doc.body = body;
    doc.readyState = 'complete';
    doc.querySelectorAll = s => require('./harness').qsa(doc, s);
    doc.querySelector = s => require('./harness').qsa(doc, s)[0] || null;
    doc.createElement = t => makeEl(t, '');
    doc.addEventListener = () => {};

    const lsStore = {
      'tsinghuayingyu-front.currUser': JSON.stringify({ id: 'u1', schoolId: 's1', serverTime: '123' }),
      'tsh_auto_brush_ai': JSON.stringify({ enabled: true, baseUrl: 'https://example.com', apiKey: 'sk-legacy-secret', model: 'm' })
    };
    const gmStore = {};
    class HostXHR {
      open() {}
      setRequestHeader() {}
      send() {}
    }
    const unsafeWin = {
      CryptoJS: { MD5: (s) => ({ toString: () => 'MD5_' + String(s).length }) },
      XMLHttpRequest: HostXHR
    };

    const legacyUrl = 'https://www.tsinghuaelt.com/legacy/course-study-student/111/222/333/hash';
    const win = {
      location: { href: legacyUrl, pathname: '/legacy/course-study-student/111/222/333/hash', search: '', hostname: 'www.tsinghuaelt.com', origin: 'https://www.tsinghuaelt.com' },
      document: doc,
      unsafeWindow: unsafeWin,
      localStorage: {
        getItem: k => (k in lsStore ? lsStore[k] : null),
        setItem: (k, v) => { lsStore[k] = String(v); },
        removeItem: k => { delete lsStore[k]; }
      },
      GM_getValue: (k, def) => (k in gmStore ? gmStore[k] : def),
      GM_setValue: (k, v) => { gmStore[k] = String(v); },
      GM_xmlhttpRequest: (opts) => opts.onload({ status: 200, responseText: '{}' }),
      crypto: { randomUUID: () => 'uuid-test-1234' },
      console: { log() {}, warn() {}, error() {} },
      setTimeout, clearTimeout, setInterval, clearInterval,
      fetch: async () => ({ status: 200, ok: true, text: async () => '{}' }),
      URLSearchParams, AbortController,
      MouseEvent: class { constructor(t, o) { Object.assign(this, { type: t }, o || {}); } },
      PointerEvent: class { constructor(t, o) { Object.assign(this, { type: t }, o || {}); } },
      Event: class { constructor(t, o) { Object.assign(this, { type: t }, o || {}); } }
    };
    win.window = win;
    win.self = win;
    win.globalThis = win;

    // 注入旧站引擎测试钩子（替换引擎 B 末尾的 setTimeout(mkUI, 1500);）
    const bStart = BUILT.indexOf('function __TSH_OLD_ENGINE__()');
    const head = BUILT.slice(0, bStart);
    const tail = BUILT.slice(bStart).replace(
      /[ \t]*setTimeout\(mkUI,\s*1500\);/,
      'globalThis.__LEGACY_TEST__ = { makeSigned, hookStudyReport, loadAiConfig, saveAiConfig, aiConfig, mkUI, setBusy };'
    );
    vm.runInContext(head + tail, vm.createContext(win), { filename: 'tsh-auto-brush.user.js' });
    const L = win.__LEGACY_TEST__;

    const signed = L.makeSigned('/tsenglish/course/stuGeneralScore?id=222&userId=u1');
    ok('沙箱下旧站 makeSigned 通过 unsafeWindow.CryptoJS 生成签名', !!(signed && /^MD5_\d+$/.test(signed.sign)), signed);

    const origHostOpen = HostXHR.prototype.open;
    L.hookStudyReport();
    ok('沙箱下旧站 hookStudyReport 挂钩宿主 unsafeWindow.XMLHttpRequest', HostXHR.prototype.open !== origHostOpen);

    L.loadAiConfig();
    ok('旧站密钥自动从 localStorage 迁移到 GM_setValue 并清除明文',
      !!gmStore['tsh_auto_brush_ai'] && !lsStore['tsh_auto_brush_ai'],
      { gm: gmStore['tsh_auto_brush_ai'], ls: lsStore['tsh_auto_brush_ai'] });

    L.mkUI();
    const panel = doc.querySelector('#b6-panel');
    const reopen = doc.querySelector('#b6-reopen');
    const startBtn = doc.querySelector('#b6-start');
    const oneBtn = doc.querySelector('#b6-one');
    ok('旧站 #b6-reopen 已移出 #b6-panel（关闭后可正常展开）',
      !!(panel && reopen && reopen.parent !== panel && reopen.parent === panel.parent));
    L.setBusy(true);
    ok('旧站 setBusy(true) 禁用其它按钮但不禁用 #b6-start（停止按钮始终可点）',
      startBtn.disabled === false && oneBtn.disabled === true,
      { startDisabled: startBtn.disabled, oneDisabled: oneBtn.disabled });
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===\n');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('\n异常:', e && e.stack || e); process.exit(1); });
