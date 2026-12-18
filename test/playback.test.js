/**
 * v2.4.0 播放增强回归测试。
 * 覆盖：倍速设置/应用、媒体类型判定、媒体进度 >50% 完成、按标签页隔离的自动刷课状态。
 * 运行：node test/playback.test.js
 */
const { buildPage, makeEnv, loadScript, makeEl } = require('./harness');
const fs = require('fs');
const path = require('path');
const BUILT = fs.readFileSync(path.join(__dirname, '..', 'tsh-auto-brush.user.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

const COURSE_ID = '2100046540487254018';
const READER_URL = 'https://www.tsinghuaelt.com/course_center/reader/student_course/' + COURSE_ID +
  '?catalogId=11399&contentId=20983';
const ROUTE = { bizId: COURSE_ID, contentType: 2, catalogId: 11399, contentId: 20983 };

function store() {
  const s = {};
  return {
    getItem: k => (k in s ? s[k] : null),
    setItem: (k, v) => { s[k] = String(v); },
    removeItem: k => { delete s[k]; }
  };
}

function makeReaderPage() {
  const doc = makeEl('html', '');
  const body = makeEl('body', '');
  doc.appendChild(body);
  const reader = makeEl('div', 'textbook-preview-content');
  body.appendChild(reader);
  doc.body = body;
  doc.readyState = 'complete';
  return { doc, body, reader };
}

(async () => {
  console.log('\n########## v2.4.0 播放增强 验证 ##########\n');

  {
    const page = buildPage();
    const env = makeEnv(page, READER_URL, async () => ({ status: 200, json: async () => ({ code: 200, data: null }) }));
    const T = await loadScript(env);

    ok('构建产物包含 1.0/1.2/1.5/2.0 倍速选项',
      ['1.0x', '1.2x', '1.5x', '2.0x'].every(t => BUILT.includes('>' + t + '</option>')));
    ok('构建产物包含后台/媒体/多开控件',
      ['id="b6-bg-play"', 'id="b6-media-play"', 'id="b6-open-window"'].every(s => BUILT.includes(s)));
    ok('多开按钮使用 noopener', BUILT.includes("window.open(location.href, '_blank', 'noopener')"));

    const cfg = T.loadPlaybackConfig();
    ok('默认后台播放开启', cfg.background === true, cfg);
    ok('默认自动刷课播放音视频开启', cfg.autoPlayMedia === true, cfg);
    ok('默认倍速为跟随站点', cfg.rate === 0, cfg);
    ok('媒体类型含 Audio/Video/AudioPage/VideoPage',
      [8, 9, 11, 12].every(t => T.AUTO_MEDIA_TYPES.has(t)));
    ok('媒体项默认不被自动刷课直接跳过', T.shouldSkipTarget(8) === false);
    ok('文本项仍被直接跳过', T.shouldSkipTarget(5) === true);
    ok('习题项必须进入', T.shouldSkipTarget(14) === false);

    const audio = makeEl('audio');
    audio.playbackRate = 1;
    audio.defaultPlaybackRate = 1;
    T.setPlaybackConfig({ rate: 1.2 });
    T.applyRateToMedia(audio);
    ok('1.2 倍速应用到媒体元素', audio.playbackRate === 1.2 && audio.defaultPlaybackRate === 1.2,
      { rate: audio.playbackRate, def: audio.defaultPlaybackRate });

    const audio2 = makeEl('audio');
    audio2.playbackRate = 1.5;
    T.setPlaybackConfig({ rate: 0 });
    T.applyRateToMedia(audio2);
    ok('跟随站点模式不改写媒体倍速', audio2.playbackRate === 1.5);
    ok('设置已持久化', JSON.parse(env.localStorage.getItem(T.PLAYBACK_CFG_KEY)).rate === 0);

    T.setPlaybackConfig({ autoPlayMedia: false });
    ok('关闭自动播放后媒体项按原逻辑跳过', T.shouldSkipTarget(8) === true);
  }

  {
    const page = makeReaderPage();
    const item = makeEl('div', 'content-item');
    item.setAttribute('data-content-id', '20983');
    const audio = makeEl('audio');
    audio.duration = 100;
    audio.currentTime = 20;
    // 用暂停态测试：mediaKeepAliveTimer 只在“正在播放”时启动，测试进程才能正常退出。
    audio.paused = true;
    audio.ended = false;
    item.appendChild(audio);
    page.reader.appendChild(item);

    const env = makeEnv(page, READER_URL, async () => ({ status: 200, json: async () => ({ code: 200, data: null }) }));
    const T = await loadScript(env);
    T.setPlaybackConfig({ rate: 1.2, autoPlayMedia: true });

    const below = await T.handleMediaContent(ROUTE);
    ok('媒体进度 20% 时等待而不是推进', below === 'wait', below);
    ok('当前内容中的媒体被应用 1.2 倍速', audio.playbackRate === 1.2, audio.playbackRate);

    audio.currentTime = 60;
    const above = await T.handleMediaContent(ROUTE);
    ok('媒体进度 60% 时按站点 >50% 判定完成', above === 'done', above);
  }

  {
    const page1 = buildPage();
    const page2 = buildPage();
    const env1 = makeEnv(page1, READER_URL, async () => ({ status: 200, json: async () => ({ code: 200, data: null }) }));
    const env2 = makeEnv(page2, READER_URL, async () => ({ status: 200, json: async () => ({ code: 200, data: null }) }));
    env1.sessionStorage = store();
    env2.sessionStorage = store();
    env2.localStorage = env1.localStorage; // 模拟同源共享的 localStorage
    const T1 = await loadScript(env1);
    const T2 = await loadScript(env2);

    T1.setAutoRun({ active: true, courseId: COURSE_ID, done: ['1'], stuck: 0 });
    ok('标签页 1 的自动刷课状态存在', (T1.getAutoRun() || {}).active === true);
    ok('标签页 2 不会被标签页 1 的状态覆盖', T2.getAutoRun() === null, T2.getAutoRun());
    ok('自动刷课状态不再写入共享 localStorage', env1.localStorage.getItem(T1.AUTO_RUN_KEY) === null);
    T1.setAutoRun(null);
    ok('停止仅清除当前标签页状态', T2.getAutoRun() === null);
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===\n');
  process.exitCode = fail ? 1 : 0;
})();
