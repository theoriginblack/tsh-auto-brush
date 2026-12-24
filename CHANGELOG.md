# Changelog

本项目基于 [WASD258-jpg/tsh-auto-brush](https://github.com/WASD258-jpg/tsh-auto-brush) `v2.3.0`（GPL-3.0-only）修改并继续以 `GPL-3.0-only` 协议发布。

## v2.4.0-fix (2026-12-24)

### 修复（高优先级审计修复）
- **试错与重做保留已有作答**：`retryUntilAnswer()` 与 `doOneRound()` 的 `redoList` 在点击 `Retry` 切回作答态后，先还原已答对客观题与 AI 主观题等既有作答到 DOM，仅对空白/未还原题补占位，移除无条件 `force = true` 覆写，避免混合节里 AI 主观题被 `'a'` 覆盖或留空撞站点提交门禁。
- **单轮执行锁释放**：修复点击「做一轮」遇到 `stopRun()` 或跨页 `resumeAutoRun()` 抢占后 `oneBusy` 未释放导致「开始刷课」永久锁死的问题。
- **旧站引擎沙箱兼容与密钥隔离**：元数据新增 `@grant unsafeWindow`，旧站引擎改经 `unsafeWindow` 访问宿主 `CryptoJS` / `XMLHttpRequest` / `player`；AI Key 与 GitHub Token 接入 `GM_getValue`/`GM_setValue` 隔离存储并走 `GM_xmlhttpRequest`；将 `#b6-reopen` 移出 `#b6-panel` 修复关闭后无法展开，`setBusy(true)` 不再禁用停止按钮。
- **媒体自动播放拦截与受限媒体防护**：`handleMediaContent()` 入口先过滤 `.zty-play-count` / `.zty-audio-play-count` 受限媒体；等待 `m.play()` Promise 结算后再渲染状态，确保自动播放被拦截时首次即显示提示。
- **同目录中间项锚点防倒跳**：`autoAdvance()` 在跳过非习题项、卡滞跳过与跳转下一节时保留 `st.startContentId = next.contentId`，修复同目录中间项启动推进两节后倒跳回前项的问题。
- **失效上报隐私脱敏与知情同意弹窗**：`reportIssue()` 附带的自检结果统一脱敏 `bizId`/`catalogId`/`contentId`；点击「查看知情同意书并授权」改为弹出真实 `#b6-consent` 弹窗确认后再授权；测试 issue 不受且不污染 24 小时去重时间戳。
- **突破 250 条 Resource Timing 缓冲上限**：引入 `PerformanceObserver` 监听 `resource` 并在 `syncObservedRoute()` 达 200 条时主动清理缓冲，防止长会话后 SPA 切章感知与提交网络监测静默失灵。

### 策略调整与代码精简
- **视频进度直接拉到末尾**：新版引擎自动刷课处理 `<video>` 时，元数据就绪后直接将 `currentTime` 拉至 `duration` 并派发 `seeking`/`seeked`/`timeupdate` 触发完成判定（`<audio>` 仍按原倍速播放到 `>50%`，受限媒体与手动观看不受影响）。
- **精简死代码与重复实现**：清理双引擎中零调用常量与死函数（`-135` 行），统一多选/下拉作答入口与按钮查找逻辑。

### 测试
- 新增 `test/must-fix.test.js`（33 项）与 `test/playback.test.js` 视频拉满用例（+5 项），全部 7 套测试共 **324 项全绿**。

## v2.4.0 (2026-12-18)

### 新增
- **媒体播放增强**（新版引擎；旧站逻辑不变）：读取页面内 `<audio>/<video>`，可按内置倍率 `1 / 1.2 / 1.5 / 2.0` 或「跟随站点」控制播放速度；站点播放器在 `loadedmetadata` 重置 `playbackRate` 后会重新应用。
- **后台播放**：切后台/切窗口时记录正在播放的媒体，若被站点或播放器暂停则短暂重试续播；媒体播放期间自动派发站点认可的用户活动事件（mousemove/wheel/keydown/scroll），避免站点 10 分钟空闲熔断，站点自身的每 10s 时长上报仍由站点完成。
- **多开播放**：自动刷课状态从 `localStorage` 改为按标签页隔离的 `sessionStorage`；新增面板「新窗口打开本节（多开）」按钮（`noopener`，新标签页不继承运行状态）。同一浏览器多标签/多窗口可各自独立运行、各自播放。
- **自动刷课真实播放媒体**：开启「自动刷课播放音视频（>50% 完成）」后，媒体类型 `Audio(8) / Video(9) / AudioPage(11) / VideoPage(12)` 不再直接调用接口标记完成，而是进入阅读器自动播放；播放进度超过 50% 后（站点判定口径）才推进下一节。
- **播放设置 UI**：面板新增 `Playback · 播放` 分组（倍速下拉、后台播放/自动刷课媒体播放开关、多开按钮），设置持久化在 `localStorage` 的 `tsh_auto_brush_playback`。

### 依据（现行站点构建 20261215141100）
- 音视频内容：`UnitAudioVideoPreview` / `UnitArticleLearningPagePreview` 在进度 `> 50` 时调用 `onSubmitCourseLearningContent` 完成；文本/双语言页由 IntersectionObserver 可见性（1s）完成。
- 阅读器每 10s 调用一次 `saveStudyTime`，要求 10 分钟内有交互事件（`mousedown/mousemove/wheel/keydown/touchstart/touchmove/scroll`）；阅读器无 `visibilitychange`/`blur` 监听。
- 播放器只在「限制播放次数」的媒体（考试/作业上下文）里暂停/限速；普通课程阅读器不禁用倍速。因此脚本对这类受限媒体（含 `.zty-play-count` / `.zty-audio-play-count`）跳过倍速与后台续播，避免干预考试/作业。
- 播放倍速只加速音视频进度/完成判定，**不会**加速站点按真实时间累计的学习时长。

### 与 v2.3.2 的集成
- 新增的媒体处理路径接入 `runId` / `throwIfCancelled()`：`handleMediaContent(route, runId)`、等待媒体完成后的 `apiMarkContentDone(..., runId)`、`autoAdvance()` 的媒体目标分支和 `setAutoRun(st, runId)`。
- 媒体页等待期间同样校验 `isRouteStill(route)`，防止 SPA 切章后把旧媒体页标记到新章节；自动刷课状态继续按标签页隔离。

### 测试
- 新增 `test/playback.test.js`（21 项）：倍速应用/持久化、构建产物 UI 控件与倍速选项、媒体类型判定、进度 20% 等待与 60% 完成、按标签页隔离的自动刷课状态。
- 合并 v2.3.2 的 10 项并发/取消测试与既有测试，共 **286 项全绿**。

## v2.3.2 (2026-12-18)

### 修复（并发、取消与状态一致性）
- **任务生命周期与真正可取消**：引入单调递增 `runId`、`AbortController` 与可取消 `sleep(ms, runId)`，全链路透传至 `loop`、`doOneRound`、`retryUntilAnswer`、`autoAdvance`、`findNextTarget`、`startAutoRun`、填充/提交及核心 `api*`/`httpPost` 请求。点击停止或重启时立即中断挂起的等待与在途 `fetch`/`GM_xmlhttpRequest`，禁止旧任务恢复执行后产生任何副作用；`stopRun(msg, runId)` 拒绝被过期旧任务误调用（`msg === null` 保留原状态提示）。
- **SPA 切章防数据错配**：将 `currentResp` 绑定至课程/章节路由快照 `currentRespKey`（`bizId|contentType|contentId`）。`syncObservedRoute()` 检测到 `contentId` 变化时立即清空旧缓存；`loadCurrentExercise()` 返回后二次核对路由，废弃在途过期响应；`fillByAnswerMap()`、`fillByAI()`、`submitAnswers()`、`retryUntilAnswer()` 与 `doOneRound()` 关键节点均校验路由归属，发现切章立即停止并提示。
- **可观测提交状态机**：新增 `submitAnswersDetailed()` 与 `waitForSubmitOutcome()`，点击 `Submit` 后轮询（最多 8s）区分 `confirmed`、`pending_confirm`、`failed` 与 `unknown`，不再将固定延迟视为成功。弹出二次确认框时立即停止等待用户手动处理；失败或结果未知时返回 `'wait'` 阻止离开未保存页面。`submitAnswers()` 仅在 `confirmed` 时返回 `true`。
- **单轮与连续执行双向互斥**：`#b6-start` 启动前同步检查 `starting || oneBusy`；`#b6-one` 在运行中拒绝启动，单轮执行中再次点击可直接取消当前任务，且 `finally` 仅在 `_activeRunId === runId` 时释放锁。
- **持久化运行状态写入所有权**：`setAutoRun(v, runId)` 在入口拒绝已取消的旧 `runId` 写入，防止 `stopRun()` 后旧任务在异步回调中复活 `tsh_auto_run`。
- **测试**：在 `test/auto-run.test.js` 新增 10 项回归测试（合计 265 项全绿），并调整 `test/issue2-fixes.test.js` 中 `waitForStableRender` 源码正则以兼容 `runId` 参数。

## v2.3.1 (2026-12-18)

### 新增与增强
- **无视目录完成度开关**：主面板新增「无视目录完成度（100% 也进入）」勾选框（默认开启，持久化于 `localStorage`），遍历时不再跳过 `progress = 100` 的目录，仍保留已答对题（`status === 1`）不覆盖。
- **错题未下发答案自动试错**：已作答章节中若存在答错/部分正确（`status = 2/3`）且尚未下发标准答案的客观题，在 `errorNumShow` 有效时自动走 `retryUntilAnswer()` 试错取答案并覆盖提交。
- **起始位置锚点 & SPA 路由感知**：
  - 从阅读器中间章节启动时记录起始 `catalogId` / `contentId`，只向后推进，不再跳回开头（支持父节点 `catalogId` 区间定位与纯 `contentId` 定位）。
  - 通过 Resource Timing（`performance.getEntriesByType('resource')`）捕获页面自身发出的最新 `/question/echo/content/{contentId}/answer`，解决阅读器内点击侧边栏切换章节时地址栏 `contentId` 不变的问题。
- **拖拽题占位试错支持**：新增 `buildDragPlaceholderRecord()`，支持 `matching_onetoonedrag`、`matching_onetomanydrag` 与 `matching_dragfillblank` 的试错占位与标准答案回填，并兼容 `standardAnswer` 字段。
- **权限与存储隔离**：将 `@grant none` 升级为 `GM_getValue`、`GM_setValue`、`GM_xmlhttpRequest` + `@connect *`，AI Key 与 GitHub Token 迁入隔离存储（自动迁移并清理旧 `localStorage`），第三方请求优先走 `GM_xmlhttpRequest` 绕过 CORS。

### 修复
- **隐藏旧章节 DOM 干扰**：新增 `isElementVisible()` 与 `getActivePreviewRoot()`，将 `getExerciseItems()`、`findSubmitButton()`、`findRetryButton()`、`ensureEditableState()` 限定在当前可见预览区内，解决 SPA 保留隐藏/0×0 旧题卡导致操作错页的问题。
- **组合题支持**：新增 `flattenLeafQuestions()` 与 `getQuestionCardPairs()`，修复 `hasUserAnswer()`、`fillByAnswerMap()`、`fillByAI()`、`submitAnswers()`、`retryUntilAnswer()`、`redoList` 与 `wrongNoAns` 对 `combined_basic` / `combined_read_comprehension` 子题的处理；修正跳过提示误把未适配题型统称为语音题的问题。
- **多行判断题（`judge_advanced`）**：新增 `findJudgeRowOptionGroups()` 修复 wrapper 与 `input` 重复计数及多类行容器识别，支持 `T`/`F` 与对象格式答案；修复 `ensureEditableState()` 在查看态（禁用单选 + `Retry` 按钮）下未点 `Retry` 的问题；`retryUntilAnswer()` 在查看态下改为先点 `Retry` 再提交，消除多余的首次服务端报错。
- **多选题（`choice_multiple`）**：新增异步 `applyMultipleAnswer()` 逐项等待 Vue 刷新 `v-model`，修复同步连点时只有最后一项生效的问题；按 `input.checked` / `.ant-checkbox-checked` 差量切换，兼容逗号/空格分隔字符串。
- **填空题与下拉题**：
  - `normalizeFillAnswer()` 对 `/`、`／`、`;`、`；` 备选答案只取第一项，同时保留 URL（含无协议头的 `www.xxx/...`、域名路径）及纯数字分数/日期，并识别纯文本 `"Answers will vary."`。
  - 修复空填空对象数组（`[{"idx":"...","answer":""}]`）被误判为已答、单空按 `|` 拆分及 `<input>` 兜底分支未格式化的问题。
  - 新增 `applyDropdownAnswer()`（等待弹层渲染、仅查可见弹层、去除 `NaN` 静默选第 0 项）。
- **翻页与自动推进**：
  - 自动刷课模式下 `doOneRound()` 不再额外调用 `clickPagination('next')`，消除与 `autoAdvance()` 的来回横跳。
  - `autoAdvance()` 跳过无法停留的跳转目标，对非习题项（`type !== 14`）直接调接口标记完成免整页刷新，`loadCurrentExercise()` 将 `code === 601` 视为无题页。
  - `doOneRound()` 改为显式返回 `'done' | 'wait' | 'stop'`，`loop()` 仅在 `'done'` 时推进；消除试错成功后的重复提交；每轮从最新 `currentResp` 重算叶子题；`autoAdvance()` 报错时正确调用 `stopRun()`；`resumeAutoRun()` 在旧站或跨课程时不强行拉回。
- **UI、网络与沙箱兼容**：
  - 移除 `PointerEvent`/`MouseEvent` 中的 `view: window`（修复油猴沙箱构造异常）；`fillInput()` 改用跨 realm 安全的原型查找。
  - 将 `#b6-reopen` 移出 `#b6-panel`，修复关闭面板后无法重新展开；为 `#b6-start`/`#b6-one`/`#b6-score` 补充重入锁与异常恢复。
  - `htmlToText()` 改用 `DOMParser`（避免 `innerHTML` 触发副作用）；`api()`/`refreshToken()` 补齐非 JSON 401/429 处理与单飞锁；`aiAnswerToValue()` 修复 `Answer: B` 误取 `A` 与中文标点匹配；`aiAsk()` 输出真实 HTTP 状态码；新增 `toSafeId()` 防止超界雪花 ID 精度丢失；`loadCoursePolicy()` 跳过教材路由；`clickPagination('prev')` 补位置兜底。
  - 更新 `expectAnswer()` 在 `status = 0/null` 时回退 `isSubjective()`；修复 `test/harness.js` `matches()` 逗号分组选择器与硬编码目录路径，补充回归测试。
