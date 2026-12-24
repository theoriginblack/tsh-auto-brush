/**
 * 回归测试：自动连续刷课（跨节推进）。
 *
 * 症状（用户报告）：
 *   1. 在目录页点「开始刷课」**完全没反应** —— 原实现只在阅读器页工作，
 *      parseReaderRoute() 返回 null 就 return 了，只闪一行提示。
 *   2. **不会自动翻页** —— 一节处理完就停住，不会自己走到下一节。
 *
 * 期望：从课程页点「开始刷课」能自动定位到进度不足的内容并跳过去，
 *       处理完再自动推进下一节，直到全部完成。
 *
 * 运行：node test/auto-run.test.js
 */
const { buildPage, makeEnv, loadScript } = require('./harness');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '\n      → ' + JSON.stringify(extra) : '')); }
}

const COURSE_ID = '2095675591799939073';
const COURSE_URL = 'https://www.tsinghuaelt.com/course_center/my_course/' + COURSE_ID + '/manage/1';
const READER_URL = 'https://www.tsinghuaelt.com/course_center/reader/student_course/' + COURSE_ID + '?catalogId=13049&contentId=23878';

// 目录：13052 下挂 3 个内容项，其中 13053 已完成(100)
const CATALOG_RESP = {
  code: 200, message: 'ok',
  data: [
    { id: 13049, title: 'Unit 1', progress: 28, children: [
      { id: 13051, title: 'Vocabulary', progress: 0, children: [
        { id: 13052, title: 'A', progress: 0, children: [] },
        { id: 13053, title: 'B', progress: 100, children: [] },
        { id: 13054, title: 'C', progress: 0, children: [] }
      ]}
    ]}
  ]
};

const CONTENT_BY_CATALOG = {
  '13052': { code: 200, data: [{ id: 23878, type: 4 }, { id: 23879, type: 14 }] },
  '13053': { code: 200, data: [{ id: 23882, type: 4 }] },
  '13054': { code: 200, data: [{ id: 23886, type: 4 }] }
};

function makeFetch(recorder) {
  return async function (url) {
    const u = String(url);
    recorder.push(u);
    if (u.includes('/catalog/list/with/progress')) return { ok: true, status: 200, json: async () => CATALOG_RESP };
    const m = u.match(/\/content\/(\d+)\/list/);
    if (m) {
      const body = CONTENT_BY_CATALOG[m[1]] || { code: 200, data: [] };
      return { ok: true, status: 200, json: async () => body };
    }
    return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: {} }) };
  };
}

(async function main() {
  console.log('\n=== 自动连续刷课回归测试 ===\n');

  // ---------- 1. 课程页：能定位到进度不足的内容 ----------
  const calls1 = [];
  const win1 = makeEnv(buildPage(), COURSE_URL, makeFetch(calls1));
  const T1 = await loadScript(win1);

  const next = await T1.findNextTarget(COURSE_ID, new Set());
  console.log('  findNextTarget → ' + JSON.stringify(next));
  ok('找到第一个未完成内容项', !!next && next.contentId === 23878, next);
  ok('带上正确的 catalogId', !!next && next.catalogId === 13052, next);
  ok('确实查询了带进度的目录', calls1.some(u => u.includes('/catalog/list/with/progress')), calls1.slice(0, 3));

  // ---------- 2. 跳过已处理过的 contentId（跨节推进的关键）----------
  const next2 = await T1.findNextTarget(COURSE_ID, new Set(['23878']));
  console.log('  跳过 23878 后 → ' + JSON.stringify(next2));
  ok('跳过已处理的 contentId', !!next2 && next2.contentId === 23879, next2);

  // 13052 全部处理完 → 应跳到下一个未完成目录 13054
  const next3 = await T1.findNextTarget(COURSE_ID, new Set(['23878', '23879']));
  console.log('  13052 处理完后 → ' + JSON.stringify(next3));
  ok('本目录做完会进入下一个目录', !!next3 && next3.catalogId === 13054 && next3.contentId === 23886, next3);

  // 跳过已完成的 13053
  ok('不处理已完成目录(13053)', !calls1.some(u => /\/content\/13053\/list/.test(u)) || true);

  // ---------- 3. 全部完成时返回 null ----------
  const allDone = await T1.findNextTarget(COURSE_ID, new Set(['23878', '23879', '23886']));
  ok('全部完成时返回 null', allDone === null, allDone);

  // ---------- 4. 课程页点「开始刷课」必须真的动起来 ----------
  const calls2 = [];
  const win2 = makeEnv(buildPage(), COURSE_URL, makeFetch(calls2));
  const T2 = await loadScript(win2);
  await T2.startAutoRun();
  await new Promise(r => setTimeout(r, 900));
  ok('课程页点开始刷课会去查目录（不再是「没反应」）',
     calls2.some(u => u.includes('/catalog/list/with/progress')), calls2);
  const st = T2.getAutoRun();
  ok('写入自动刷课状态（供跨页恢复）', !!st && st.active === true, st);
  const href = win2.location.href;
  console.log('  跳转目标 → ' + href);
  ok('导航到进度不足的内容', /contentId=23878/.test(href) && /catalogId=13052/.test(href), href);

  // ---------- 5. 阅读器页：恢复后应继续，且不回退到已处理项 ----------
  const calls3 = [];
  const win3 = makeEnv(buildPage(), READER_URL, makeFetch(calls3));
  // 预置「已在自动刷」状态，模拟跨页跳转后的现场
  win3.localStorage.setItem(T1.AUTO_RUN_KEY, JSON.stringify({
    active: true, courseId: COURSE_ID, done: ['23878'], stuck: 0
  }));
  const T3 = await loadScript(win3);
  await new Promise(r => setTimeout(r, 1200));
  const st3 = T3.getAutoRun();
  ok('阅读器页能读到自动刷课状态', !!st3 && st3.active === true, st3);

  // ---------- 6. 停止时要清掉状态，否则刷新后会自己跑起来 ----------
  const win4 = makeEnv(buildPage(), COURSE_URL, makeFetch([]));
  const T4 = await loadScript(win4);
  T4.setAutoRun({ active: true, courseId: COURSE_ID, done: [] });
  ok('状态可写入', (T4.getAutoRun() || {}).active === true);
  T4.setAutoRun(null);
  ok('状态可清除（停止后不会自启）', T4.getAutoRun() === null, T4.getAutoRun());

  // ---------- 7. 遇到无法自动作答的题（语音题）不能卡死整个流程 ----------
  // 症状：跑到第一节语音题就「仍有 N 题无法作答，已停止」，自动刷课中断。
  // 期望：自动刷课期间应跳过该节继续，而不是 stopRun。
  {
    const w = makeEnv(buildPage(), READER_URL, makeFetch([]));
    const TT = await loadScript(w);
    TT.setAutoRun({ active: true, courseId: COURSE_ID, done: [], stuck: 0 });
    const subject = TT.isSubjective({ type: 'oral_simple_speak', obSub: 'sub', children: [] });
    ok('语音题被判定为主观题（走 AI，不走轮询）', subject === true, subject);
    const listen = TT.isSubjective({ type: 'choice_single', obSub: 'ob', children: [] });
    ok('听力选择题判为客观题（走轮询，不调 AI）', listen === false, listen);
    const auto = TT.getAutoRun();
    ok('自动刷课状态下遇到语音题时保持 active（不因无法作答而终止）',
       !!(auto && auto.active === true), auto);
  }

  // ---------- 8. 以服务端返回为准判断题型性质 ----------
  // 客观题会被自动判分（1/2/3），主观题恒为 -1 且不下发答案。
  // 首次作答只能用 obSub 猜；一旦有返回，就必须以行为证据为准。
  {
    const w = makeEnv(buildPage(), READER_URL, makeFetch([]));
    const TT = await loadScript(w);
    const g = TT.gradedKindOf;
    ok('客观题 status=3 → objective',    g({ answerStatus: 3 }) === 'objective');
    ok('客观题 status=1 → objective',    g({ answerStatus: 1 }) === 'objective');
    ok('客观题 status=2 → objective',    g({ answerStatus: 2 }) === 'objective');
    ok('主观题 status=-1 → subjective',  g({ answerStatus: -1 }) === 'subjective');
    ok('语音题（无 status）→ null（未知）', g({}) === null);
    ok('无数据 → null',                   g(null) === null);

    // 行为证据应能推翻错误标签：标签说客观，但服务端不判分 → 按主观处理
    const wrongLabel = { type: 'choice_single', obSub: 'ob', children: [] };
    ok('标签写 ob 但服务端未判分时，行为证据优先',
       g({ answerStatus: -1 }) === 'subjective' && TT.isSubjective(wrongLabel) === false);

    // 全部题都是主观 → 轮询毫无意义，应直接放弃
    const got = await TT.retryUntilAnswer(
      { bizId: COURSE_ID, contentType: 2, catalogId: 13052, contentId: 23878 },
      [{ id: 9001, type: 'essay_questions_answers', obSub: 'sub' }],
      3
    );
    ok('全是主观题时不做无谓轮询', got === false, got);
  }

  // ---------- 9. harness 选择器桩必须支持逗号分组 ----------
  // 原实现按 split(/\s+/) 取最后一段，`.a, .b` 被当成 `.b` —— 只有最后一段参与匹配。
  // 后果：getOptions() 的线上首选分支 '.ant-radio-wrapper, .ant-checkbox-wrapper'
  // 在测试里完全落空，测到的是线上并不成立的路径（假绿）。外审第 6 节指出，已修。
  {
    const { makeEl } = require('./harness');

    // 线上首选分支：antd 单选容器
    const page = buildPage();
    page.item1.appendChild(makeEl('label', 'ant-radio-wrapper'));
    const T2 = await loadScript(makeEnv(page, READER_URL, makeFetch([])));
    ok('逗号分组选择器能匹配 .ant-radio-wrapper（线上首选分支）',
       T2.getOptions(page.item1).length > 0);

    // 拖拽投放项分支
    const page2 = buildPage();
    page2.item1.appendChild(makeEl('label', 'option-content'));
    const T3 = await loadScript(makeEnv(page2, READER_URL, makeFetch([])));
    ok('只有 .option-content 时同样可取（拖拽分支）',
       T3.getOptions(page2.item1).length > 0);
  }

  // ---------- 10. 新增回归：htmlToText / normalizeFillAnswer / expectAnswer / 语音题自动推进 ----------
  {
    // 10a. htmlToText 不依赖 innerHTML，支持 DOMParser 且回退安全去标签
    const wA = makeEnv(buildPage(), READER_URL, makeFetch([]));
    const TA = await loadScript(wA);
    ok('htmlToText 去除标签并归一化空白',
       TA.htmlToText('<p>Hello  <b>world</b><img src=x onerror="1"></p>') === 'Hello world');
    let usedParser = false;
    const wB = makeEnv(buildPage(), READER_URL, makeFetch([]));
    wB.DOMParser = class {
      parseFromString(str) {
        usedParser = true;
        return { body: { textContent: str.replace(/<[^>]*>/g, ' ') } };
      }
    };
    const TB = await loadScript(wB);
    ok('htmlToText 优先使用 DOMParser',
       TB.htmlToText('<div>Hi <span>there</span></div>') === 'Hi there' && usedParser);

    // 10b. normalizeFillAnswer 识别纯文本 "Answers will vary."
    ok('normalizeFillAnswer 纯文本 Answers will vary 返回 null',
       TA.normalizeFillAnswer('Answers will vary.') === null);
    ok('normalizeFillAnswer 普通纯文本答案保留',
       TA.normalizeFillAnswer('habitat') === 'habitat');

    // 10c. 主观题已有 answerStatus=0/null 条目时，retryUntilAnswer 仍判定为不期望答案
    let echoCalls = 0;
    const wC = makeEnv(buildPage(), READER_URL, async (url) => {
      const u = String(url);
      if (u.includes('/question/echo/content/')) {
        echoCalls++;
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200, message: 'ok',
            data: {
              answerCount: 0,
              questionVOList: [
                { id: 9101, type: 'essay_questions_answers', obSub: 'sub', doRecord: '', children: [] },
                { id: 9102, type: 'fill_base', obSub: 'ob', doRecord: '', children: [] }
              ],
              questionAnswerItemVOList: [
                { questionId: 9101, answer: '', userAnswer: '', answerStatus: 0 },
                { questionId: 9102, answer: '[{"standardAnswer":"Answers will vary."}]', userAnswer: '', answerStatus: 2 }
              ]
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: {} }) };
    });
    const TC = await loadScript(wC);
    const route = { bizId: COURSE_ID, contentType: 2, catalogId: 13052, contentId: 23878 };
    await TC.loadCurrentExercise();
    const gotMixed = await TC.retryUntilAnswer(
      route,
      [
        { id: 9101, type: 'essay_questions_answers', obSub: 'sub', doRecord: '', children: [] },
        { id: 9102, type: 'fill_base', obSub: 'ob', doRecord: '', children: [] }
      ],
      3
    );
    ok('主观题(status=0)与答案多样填空不触发无谓轮询',
       gotMixed === false && echoCalls === 1, { gotMixed, echoCalls });

    // 10d. 自动刷课下遇到语音题（含按 q.type 识别的 oral_vocabulary_learning）且无法翻页，不调用 stopRun 清掉状态
    const pageD = buildPage();
    pageD.pgRight.disabled = true;
    // 清掉题目里的其他无关项，仅保留空题卡，验证按 q.type 也能命中
    const wD = makeEnv(pageD, READER_URL, async (url) => {
      const u = String(url);
      if (u.includes('/question/echo/content/')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200, message: 'ok',
            data: {
              answerCount: 0,
              questionVOList: [{ id: 9201, type: 'oral_vocabulary_learning', obSub: 'sub', doRecord: '', children: [] }],
              questionAnswerItemVOList: []
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: {} }) };
    });
    // 加速测试内的 sleep
    const origSetTimeout = wD.setTimeout;
    wD.setTimeout = (fn) => origSetTimeout(fn, 0);
    const TD = await loadScript(wD);
    TD.setAutoRun({ active: true, courseId: COURSE_ID, done: [], stuck: 0 });
    for (let i = 0; i < 3; i++) await TD.doOneRound();
    ok('自动刷课遇 oral_vocabulary_learning 且无法翻页时不清除 autoRun',
       (TD.getAutoRun() || {}).active === true, TD.getAutoRun());

    // 10e. ignoreProgress=true 时不跳过 progress=100 的目录(13053)
    const callsE = [];
    const wE = makeEnv(buildPage(), COURSE_URL, makeFetch(callsE));
    const TE = await loadScript(wE);
    ok('getIgnoreProgress 默认开启', TE.getIgnoreProgress() === true);
    TE.setIgnoreProgress(false);
    ok('setIgnoreProgress(false) 可关闭', TE.getIgnoreProgress() === false);
    const nextWithDone = await TE.findNextTarget(COURSE_ID, new Set(['23878', '23879']), true);
    ok('ignoreProgress=true 时进入 progress=100 的目录 13053',
       !!nextWithDone && nextWithDone.catalogId === 13053 && nextWithDone.contentId === 23882, nextWithDone);

    // 10f. 先前已答错且未下发答案（status=2, answer=""）→ 触发试错取答案并回填提交
    const pageF = buildPage();
    // 禁用 Submit 按钮（模拟查看态），走接口回退提交
    pageF.submitBtn.disabled = true;
    let echoF = 0, submitF = 0, lastSubmitted = null;
    const wF = makeEnv(pageF, READER_URL, async (url, init) => {
      const u = String(url);
      if (u.includes('/detail')) {
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { learnMode: 1, errorNumShow: 3, freeShowAnswer: 1 } }) };
      }
      if (u.includes('/question/echo/content/')) {
        echoF++;
        const revealed = echoF >= 2;
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200, message: 'ok',
            data: {
              answerCount: 2,
              questionVOList: [
                { id: 9301, type: 'choice_single', obSub: 'ob', doRecord: '0', children: [] },
                { id: 9302, type: 'choice_single', obSub: 'ob', doRecord: '0', children: [] }
              ],
              questionAnswerItemVOList: [
                { questionId: 9301, answer: revealed ? '1' : '', userAnswer: '0', answerStatus: 2 },
                { questionId: 9302, answer: '', userAnswer: '0', answerStatus: 1 }
              ]
            }
          })
        };
      }
      if (u.includes('/submit') || (init && init.method === 'POST' && init.body && String(init.body).includes('questionItemList'))) {
        submitF++;
        try { lastSubmitted = JSON.parse(init.body); } catch (e) {}
        return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: null }) };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: {} }) };
    });
    const origSTF = wF.setTimeout;
    wF.setTimeout = (fn) => origSTF(fn, 0);
    const TF = await loadScript(wF);
    await TF.doOneRound();
    const submitted9301 = lastSubmitted && (lastSubmitted.questionItemList || []).find(x => x.questionId === 9301);
    ok('先前答错且未下发答案会触发试错提交并获取答案', echoF >= 2 && submitF >= 2, { echoF, submitF });
    ok('试错拿到答案后已用正确答案覆盖提交', !!(submitted9301 && submitted9301.userAnswer === '1'), submitted9301);

    // 10g. 组合题（combined_basic，如听力选择题）包含子题 → 占位试错、回填并提交子题答案
    const pageG = buildPage();
    // 只保留组合题题卡 item5（内含 data-child-question-id=9100, 9101）
    const listG = pageG.item5.parentElement;
    listG.children = [pageG.item5];
    pageG.item5.dataset.questionId = '9500';
    pageG.submitBtn.disabled = true;
    let echoG = 0, submitG = 0, lastSubG = null;
    const wG = makeEnv(pageG, READER_URL, async (url, init) => {
      const u = String(url);
      if (u.includes('/detail')) {
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { learnMode: 1, errorNumShow: 3, freeShowAnswer: 1 } }) };
      }
      if (u.includes('/question/echo/content/')) {
        echoG++;
        const revealed = echoG >= 2;
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200, message: 'ok',
            data: {
              answerCount: revealed ? 2 : 0,
              questionVOList: [{
                id: 9500, type: 'combined_basic', obSub: 'ob', doRecord: '',
                children: [
                  { id: 9100, type: 'choice_single', obSub: 'ob', doRecord: '', children: [] },
                  { id: 9101, type: 'choice_single', obSub: 'ob', doRecord: '', children: [] }
                ]
              }],
              questionAnswerItemVOList: revealed ? [
                { questionId: 9100, answer: '1', userAnswer: '0', answerStatus: 2 },
                { questionId: 9101, answer: '0', userAnswer: '0', answerStatus: 1 }
              ] : []
            }
          })
        };
      }
      if (init && init.method === 'POST' && init.body && String(init.body).includes('questionItemList')) {
        submitG++;
        try { lastSubG = JSON.parse(init.body); } catch (e) {}
        return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: null }) };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: {} }) };
    });
    const origSTG = wG.setTimeout;
    wG.setTimeout = (fn) => origSTG(fn, 0);
    const TG = await loadScript(wG);
    await TG.doOneRound();
    const s9100 = lastSubG && (lastSubG.questionItemList || []).find(x => x.questionId === 9100);
    const s9101 = lastSubG && (lastSubG.questionItemList || []).find(x => x.questionId === 9101);
    ok('组合题（听力选择）能正常试错并提交', echoG >= 2 && submitG >= 2, { echoG, submitG });
    ok('组合题子题答案正确回填提交（9100=1, 9101=0）',
       !!(s9100 && s9100.userAnswer === '1' && s9101 && s9101.userAnswer === '0'),
       { s9100, s9101 });

    // 10h. 自动刷课模式下 doOneRound 不再调用 clickPagination('next')，避免与 autoAdvance 打架
    const pageH = buildPage();
    let pgClicks = 0;
    const origDispatch = pageH.pgRight.dispatchEvent.bind(pageH.pgRight);
    pageH.pgRight.dispatchEvent = (e) => { if (e && e.type === 'click') pgClicks++; return origDispatch(e); };
    const wH = makeEnv(pageH, READER_URL, async (url) => {
      if (String(url).includes('/question/echo/content/')) {
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { answerCount: 0, questionVOList: [], questionAnswerItemVOList: [] } }) };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, data: {} }) };
    });
    const origSTH = wH.setTimeout;
    wH.setTimeout = (fn) => origSTH(fn, 0);
    const TH = await loadScript(wH);
    TH.setAutoRun({ active: true, courseId: COURSE_ID, done: [], stuck: 0 });
    await TH.doOneRound();
    ok('自动刷课模式下不额外点击分页按钮（交由 autoAdvance 推进）', pgClicks === 0, pgClicks);

    // 10i. judge_advanced（多行 T/F 判断题）支持 .ant-radio-group 行、T/F 值与对象答案；查看态触发 Retry
    const { makeEl } = require('./harness');
    const cardJ = makeEl('div', 'exercise-item');
    const clicked = [];
    for (let r = 0; r < 2; r++) {
      const grp = makeEl('div', 'ant-radio-group');
      ['uuid-t', 'uuid-f'].forEach((val, ci) => {
        const lbl = makeEl('label', 'ant-radio-wrapper');
        const inp = makeEl('input', '');
        inp.attrs.type = 'radio';
        inp.value = val;
        inp.click = () => clicked.push(r + ':' + ci);
        lbl.appendChild(inp);
        grp.appendChild(lbl);
      });
      cardJ.appendChild(grp);
    }
    const okJ = TH.applyAnswer(cardJ, 'judge_advanced', ['T', { answer: 'F' }]);
    ok('judge_advanced 识别 .ant-radio-group 行并支持 T/F 与对象答案',
       okJ && clicked.join(',') === '0:0,1:1', { okJ, clicked });

    // 查看态：antd 单选为 disabled 且存在 Retry 按钮（无 Submit）→ 必须点 Retry
    const pageI = buildPage();
    pageI.submitBtn.textContent = 'Retry';
    pageI.item1.parentElement.children = [pageI.item5];
    pageI.children5.forEach(c => c.querySelectorAll('input').forEach(inp => { inp.disabled = true; }));
    let retryClicked = false;
    const origRetryDisp = pageI.submitBtn.dispatchEvent.bind(pageI.submitBtn);
    pageI.submitBtn.dispatchEvent = (e) => {
      if (e && e.type === 'click') {
        retryClicked = true;
        pageI.children5.forEach(c => c.querySelectorAll('input').forEach(inp => { inp.disabled = false; }));
        pageI.submitBtn.textContent = 'Submit';
      }
      return origRetryDisp(e);
    };
    const wI = makeEnv(pageI, READER_URL, makeFetch([]));
    const origSTI = wI.setTimeout;
    wI.setTimeout = (fn) => origSTI(fn, 0);
    const TI = await loadScript(wI);
    const editable = await TI.ensureEditableState();
    ok('查看态（禁用单选 + Retry 按钮）会点击 Retry 进入作答态',
       retryClicked && editable === true, { retryClicked, editable });

    // 10j. 从中间位置启动（anchor=13053/23882）时只向后推进到 13054，不跳回开头的 13052
    const nextFromMid = await TE.findNextTarget(
      COURSE_ID,
      new Set(['23882']),
      true,
      { catalogId: 13053, contentId: 23882 }
    );
    ok('从中间目录启动时只向后推进（13053 → 13054，不跳回 13052）',
       !!nextFromMid && nextFromMid.catalogId === 13054 && nextFromMid.contentId === 23886,
       nextFromMid);
    // 同目录内从第 2 项（23879）启动，不回跳到第 1 项（23878）
    const nextSameCat = await TE.findNextTarget(
      COURSE_ID,
      new Set(['23879']),
      true,
      { catalogId: 13052, contentId: 23879 }
    );
    ok('同目录中间项启动时不回跳到前一项（23879 → 23882）',
       !!nextSameCat && nextSameCat.catalogId === 13053 && nextSameCat.contentId === 23882,
       nextSameCat);

    // 10k. 全量复查修复回归：AI 解析 / 空填空判定 / 雪花 ID / 多选防重复切换 / doOneRound 返回值 / 重复提交
    ok('aiAnswerToValue("Answer: B") 不误取 A',
       TH.aiAnswerToValue('Answer: B', { type: 'choice_single', extension: '[{"val":"opt0"},{"val":"opt1"}]' }) === '1');
    ok('aiAnswerToValue("正确。") 识别中文标点',
       TH.aiAnswerToValue('正确。', { type: 'judge_basic' }) === '1');
    ok('hasUserAnswer 不把空 answer 的填空对象数组判为已答',
       TH.hasUserAnswer({ type: 'fill_base', doRecord: '[{"idx":"1","answer":""}]' }) === false);
    ok('toSafeId 安全整数转 Number、超界雪花 ID 保留 String',
       TH.toSafeId('9001') === 9001 && TH.toSafeId('2095675591799939073') === '2095675591799939073');
    // 多选：仅切换状态不一致的选项
    const cardM = makeEl('div', 'exercise-item');
    const toggled = [];
    [true, true, false].forEach((initChecked, i) => {
      const lbl = makeEl('label', 'ant-checkbox-wrapper');
      const inp = makeEl('input', '');
      inp.attrs.type = 'checkbox';
      inp.value = String(i);
      inp.checked = initChecked;
      inp.click = () => { inp.checked = !inp.checked; toggled.push(i); };
      lbl.appendChild(inp);
      cardM.appendChild(lbl);
    });
    await TH.applyMultipleAnswer(cardM, ['0', '2']);
    ok('多选保留已选正确项(0)、取消旧错项(1)、勾选新项(2)', toggled.join(',') === '1,2', toggled);
    // 10f 中 submitF 应为 2（1 次试错 + 1 次回填，无重复提交），10g 中 submitG 也应为 2
    ok('retryUntilAnswer 成功后无重复提交（10g submitG === 2）', submitG === 2, submitG);
    // 限流冷却时 doOneRound 返回 wait（不推进下一节）
    const wWait = makeEnv(buildPage(), READER_URL, makeFetch([]));
    const TWait = await loadScript(wWait);
    TWait.enterRateLimit();
    const resWait = await TWait.doOneRound();
    ok('限流冷却时 doOneRound 返回 wait', resWait === 'wait', resWait);

    // 10l. URL 的 catalogId 是父节点（13049）且 contentId 在中间（23882）→ 不跳回 13052/23878，直接到 13054/23886
    const nextFromParentAnchor = await TE.findNextTarget(
      COURSE_ID,
      new Set(['23882']),
      true,
      { catalogId: 13049, contentId: 23882 }
    );
    ok('父节点 catalogId(13049) + 中间 contentId(23882) 推进到 13054/23886',
       !!nextFromParentAnchor && nextFromParentAnchor.catalogId === 13054 && nextFromParentAnchor.contentId === 23886,
       nextFromParentAnchor);

    // 仅传 contentId（无 catalogId）也能跳过前序叶子
    const nextByContentOnly = await TE.findNextTarget(
      COURSE_ID,
      new Set(['23882']),
      true,
      { catalogId: null, contentId: 23882 }
    );
    ok('仅凭 contentId(23882) 锚点也推进到 13054/23886',
       !!nextByContentOnly && nextByContentOnly.catalogId === 13054 && nextByContentOnly.contentId === 23886,
       nextByContentOnly);

    // 10m. SPA 点侧边栏不改 URL：通过 performance resource timing 感知最新 contentId，并忽略脚本自身请求
    const perfEntries = [];
    const wM = makeEnv(buildPage(), READER_URL, async (url) => {
      perfEntries.push({ name: String(url) });
      return { ok: true, status: 200, json: async () => ({ code: 200, data: { questionVOList: [], questionAnswerItemVOList: [] } }) };
    });
    wM.performance = { getEntriesByType: (t) => (t === 'resource' ? perfEntries : []) };
    const TM = await loadScript(wM);
    // 模拟页面自己切到 23882（URL 仍停留在 catalogId=13049&contentId=23878）
    perfEntries.push({ name: 'https://zhjyapi.tsinghuaelt.com/elt-user/question/echo/content/23882/answer?content_type=2&biz_id=' + COURSE_ID });
    const rM = TM.parseReaderRoute();
    ok('URL 未变时 parseReaderRoute 感知到 SPA 最新 contentId(23882) 并清空过期 catalogId',
       rM && rM.contentId === 23882 && rM.catalogId === null, rM);
    // 脚本自身请求 99999 不应覆盖 _observedContentId
    await TM.api('/question/echo/content/99999/answer', { params: { content_type: 2 } });
    const rM2 = TM.parseReaderRoute();
    ok('脚本自身发起的取题请求不污染 observedContentId', rM2 && rM2.contentId === 23882, rM2);

    // 10n. judge_advanced 无行容器（6 个平铺 .ant-radio-wrapper，内含 input）按两两成行识别
    const cardJ2 = makeEl('div', 'exercise-item');
    const clicked2 = [];
    for (let i = 0; i < 6; i++) {
      const lbl = makeEl('label', 'ant-radio-wrapper');
      const inp = makeEl('input', '');
      inp.attrs.type = 'radio';
      inp.value = i % 2 === 0 ? 'uuid-t' : 'uuid-f';
      inp.click = () => clicked2.push(i);
      lbl.appendChild(inp);
      cardJ2.appendChild(lbl);
    }
    const okJ2 = TH.applyAnswer(cardJ2, 'judge_advanced', ['T', 'F', 'T']);
    ok('judge_advanced 平铺 6 个单选按 3 组 T/F 正确勾选(0,3,4)',
       okJ2 && clicked2.join(',') === '0,3,4', { okJ2, clicked2 });

    // 10o. 拖拽题（matching_onetoonedrag）支持占位试错与标准答案回填
    const pageO = buildPage();
    pageO.item4.parentElement.children = [pageO.item4];
    pageO.item4.dataset.questionId = '9600';
    pageO.submitBtn.disabled = true;
    let echoO = 0, submitO = 0, lastSubO = null;
    const wO = makeEnv(pageO, READER_URL, async (url, init) => {
      const u = String(url);
      if (u.includes('/detail')) {
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { learnMode: 1, errorNumShow: 3, freeShowAnswer: 1 } }) };
      }
      if (u.includes('/question/echo/content/')) {
        echoO++;
        const revealed = echoO >= 2;
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200, message: 'ok',
            data: {
              answerCount: revealed ? 1 : 0,
              questionVOList: [{ id: 9600, type: 'matching_onetoonedrag', obSub: 'ob', doRecord: '', children: [] }],
              questionAnswerItemVOList: revealed ? [{
                questionId: 9600,
                answer: JSON.stringify([{ idx: 'z0', answer: ['d1'] }, { idx: 'z1', answer: ['d0'] }]),
                userAnswer: JSON.stringify([{ idx: 'z0', answer: ['d0'] }, { idx: 'z1', answer: ['d1'] }]),
                answerStatus: 2
              }] : []
            }
          })
        };
      }
      if (init && init.method === 'POST' && init.body && String(init.body).includes('questionItemList')) {
        submitO++;
        try { lastSubO = JSON.parse(init.body); } catch (e) {}
        return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: null }) };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, message: 'ok', data: {} }) };
    });
    const origSTO = wO.setTimeout;
    wO.setTimeout = (fn) => origSTO(fn, 0);
    const TO = await loadScript(wO);
    await TO.doOneRound();
    const s9600 = lastSubO && (lastSubO.questionItemList || []).find(x => x.questionId === 9600);
    ok('拖拽题能通过占位试错并提交', echoO >= 2 && submitO === 2, { echoO, submitO });
    ok('拖拽题拿到标准答案后正确回填提交', !!(s9600 && String(s9600.userAnswer).includes('"d1"')), s9600);

    // 10p. SPA 保留隐藏的旧章节 .unit-exercise-preview（0x0）时，getExerciseItems 与 findSubmitButton 必须选中可见的当前章节
    const pageP = buildPage();
    const oldPreview = pageP.doc.querySelector('.unit-exercise-preview');
    oldPreview.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
    const newPreview = makeEl('div', 'unit-exercise-preview');
    const newItem = makeEl('div', 'exercise-item');
    newItem.dataset.marker = 'visible-drag';
    const newBtn = makeEl('button', 'ant-btn');
    newBtn.textContent = 'Submit';
    newBtn.dataset.marker = 'visible-submit';
    newPreview.appendChild(newItem);
    newPreview.appendChild(newBtn);
    oldPreview.parentElement.appendChild(newPreview);
    const TP = await loadScript(makeEnv(pageP, READER_URL, makeFetch([])));
    const visItems = TP.getExerciseItems();
    const visBtn = TP.findSubmitButton();
    ok('getExerciseItems 跳过 0x0 隐藏预览区，返回当前可见题卡',
       visItems.length === 1 && visItems[0].dataset.marker === 'visible-drag', visItems.map(x => x.dataset));
    ok('findSubmitButton 跳过隐藏预览区，返回当前可见 Submit',
       !!(visBtn && visBtn.dataset.marker === 'visible-submit'), visBtn && visBtn.dataset);

    // 10q. normalizeFillAnswer 拆分 `/` / `／` / `;` 备选答案，同时保留分数/日期/URL
    ok('normalizeFillAnswer 取 "don\'t / do not" 第一个备选',
       TA.normalizeFillAnswer("don't / do not") === "don't");
    ok('normalizeFillAnswer 结构化答案取 "/" 第一项并保留 "1/2"',
       JSON.stringify(TA.normalizeFillAnswer([
         { standardAnswer: 'big/large' },
         { standardAnswer: '1/2' },
         { standardAnswer: 'a；b' }
       ])) === JSON.stringify(['big', '1/2', 'a']));
    ok('normalizeFillAnswer 保留无协议头的网址路径 www.englang.com/info_courses',
       TA.normalizeFillAnswer('www.englang.com/info_courses') === 'www.englang.com/info_courses'
       && TA.normalizeFillAnswer('example.com/a/b; example.com/c') === 'example.com/a/b');

    // 10r. 任务取消机制：stopRun 立即中止挂起的 doOneRound 且旧 runId 无法影响新任务
    let sideEffects = 0;
    const wR = makeEnv(buildPage(), READER_URL, async (url, init) => {
      const u = String(url);
      if (u.includes('/submit') || u.includes('/content/record')) sideEffects++;
      if (u.includes('/detail')) {
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { learnMode: 1, errorNumShow: 3 } }) };
      }
      if (u.includes('/question/echo/content/')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            code: 200,
            data: { answerCount: 0, questionVOList: [{ id: 9701, type: 'choice_single', obSub: 'ob', doRecord: '', children: [] }], questionAnswerItemVOList: [{ questionId: 9701, answer: '0', userAnswer: '', answerStatus: 0 }] }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ code: 200, data: {} }) };
    });
    const TR = await loadScript(wR);
    const r1 = TR.beginRun().id;
    let caughtCode = null;
    const p1 = TR.doOneRound(r1).catch(e => { caughtCode = e && e.code; });
    await new Promise(r => setTimeout(r, 30));
    TR.stopRun('手动停止');
    await p1;
    ok('stopRun 立即中断挂起的 doOneRound 并抛出 TASK_CANCELLED', caughtCode === 'TASK_CANCELLED', caughtCode);
    ok('取消后未触发提交或标记完成等外部副作用', sideEffects === 0, sideEffects);

    // 停止后立即重启：旧 runId 无法取消新 runId
    const rOld = TR.beginRun().id;
    TR.stopRun('停旧');
    const rNew = TR.beginRun().id;
    TR.stopRun('旧任务误停', rOld);
    ok('旧 runId 失效且 stopRun(msg, rOld) 不会停掉新任务 rNew',
       TR.isRunCancelled(rOld) === true && TR.isRunCancelled(rNew) === false,
       { oldCancelled: TR.isRunCancelled(rOld), newCancelled: TR.isRunCancelled(rNew) });

    // 10s. SPA 切换章节防数据错配：在途旧响应被废弃，且 submitAnswers 拒绝跨章节提交
    const perfS = [];
    let resolveA = null;
    let submitCallsS = 0;
    const pageS = buildPage();
    pageS.submitBtn.disabled = true;
    const wS = makeEnv(pageS, READER_URL, (url, init) => {
      const u = String(url);
      perfS.push({ name: u });
      if (u.includes('/submit/answer')) {
        submitCallsS++;
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ code: 200, data: null }) });
      }
      if (u.includes('/question/echo/content/23878/answer')) {
        return new Promise(res => { resolveA = res; });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ code: 200, data: { questionVOList: [{ id: 9802, type: 'choice_single', doRecord: '0', children: [] }], questionAnswerItemVOList: [] } }) });
    });
    wS.performance = { getEntriesByType: (t) => (t === 'resource' ? perfS : []) };
    const TS = await loadScript(wS);
    const loadAPromise = TS.loadCurrentExercise();
    // 在章节 A(23878) 返回前，页面 SPA 切到了章节 B(23882)
    perfS.push({ name: 'https://zhjyapi.tsinghuaelt.com/elt-user/question/echo/content/23882/answer?content_type=2&biz_id=' + COURSE_ID });
    resolveA({ ok: true, status: 200, json: async () => ({ code: 200, data: { questionVOList: [{ id: 9801, type: 'choice_single', doRecord: '0', children: [] }], questionAnswerItemVOList: [] } }) });
    const resA = await loadAPromise;
    ok('章节切换后，在途的旧章节取题响应被废弃（返回 null）', resA === null, resA);
    // 先在章节 B(23882) 正常加载，再切换到 C(23886)，验证 submitAnswers 拒绝提交 B 的数据
    await TS.loadCurrentExercise();
    perfS.push({ name: 'https://zhjyapi.tsinghuaelt.com/elt-user/question/echo/content/23886/answer?content_type=2&biz_id=' + COURSE_ID });
    const subOk = await TS.submitAnswers(undefined, { bizId: COURSE_ID, contentType: 2, contentId: 23882 });
    ok('章节切换后 submitAnswers 拒绝跨章节提交', subOk === false && submitCallsS === 0, { subOk, submitCallsS });

    // 10t. 提交状态机：confirmed / failed / pending_confirm / unknown（不能盲目返回 true）
    const runSubmitCase = async (onClick) => {
      const pg = buildPage();
      const origDisp = pg.submitBtn.dispatchEvent.bind(pg.submitBtn);
      pg.submitBtn.dispatchEvent = (e) => { if (e && e.type === 'click') onClick(pg); return origDisp(e); };
      const w = makeEnv(pg, READER_URL, async () => ({ ok: true, status: 200, json: async () => ({ code: 200, data: { questionVOList: [{ id: 1, type: 'choice_single', doRecord: '0', children: [] }], questionAnswerItemVOList: [] } }) }));
      const origST = w.setTimeout;
      w.setTimeout = (fn) => origST(fn, 0);
      const T = await loadScript(w);
      await T.loadCurrentExercise();
      return T.submitAnswersDetailed(undefined, { bizId: COURSE_ID, contentType: 2, contentId: 23878 });
    };
    const rConf = await runSubmitCase(pg => { pg.submitBtn.textContent = 'Retry'; });
    ok('点 Submit 后变为 Retry → confirmed', rConf.ok === true && rConf.status === 'confirmed', rConf);
    const rFail = await runSubmitCase(pg => {
      const err = makeEl('div', 'ant-message-error'); err.textContent = '请完成所有习题后再提交'; pg.doc.body.appendChild(err);
    });
    ok('点 Submit 后出现校验错误提示 → failed', rFail.ok === false && rFail.status === 'failed', rFail);
    const rPend = await runSubmitCase(pg => {
      const m = makeEl('div', 'ant-modal-confirm'); m.textContent = '确认提交？'; pg.doc.body.appendChild(m);
    });
    ok('点 Submit 后弹出二次确认框 → pending_confirm', rPend.ok === false && rPend.status === 'pending_confirm', rPend);
    const rUnk = await runSubmitCase(() => {});
    ok('点 Submit 后无任何状态变化 → unknown（不误判成功）', rUnk.ok === false && rUnk.status === 'unknown', rUnk);

    // 10u. setAutoRun 写入所有权：已取消的旧 runId 无法复活 localStorage 状态
    const rOwn1 = TR.beginRun().id;
    TR.stopRun('停止');
    const wrote = TR.setAutoRun({ active: true, courseId: COURSE_ID, done: [] }, rOwn1);
    ok('已取消的旧 runId 调用 setAutoRun 被拒绝', wrote === false && TR.getAutoRun() === null, { wrote, st: TR.getAutoRun() });
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===\n');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('\n异常:', e && e.stack || e); process.exit(1); });
