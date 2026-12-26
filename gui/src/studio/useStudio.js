import { scoreFor, labelScore } from '../scoreView.js'
import { computed, reactive, watch, onMounted, onUnmounted } from 'vue'
import { native, windows } from '../native'
import {
  initial,
  toFen,
  readFen,
  validate,
  moves,
  legal,
  parseMove,
  hidden,
  side,
  opp,
  team,
  names,
  keys,
  homeBack,
  advance,
  drawPiece,
  estimatePool,
  modeTitle,
  notation,
  inCheck,
  hasMove,
  destinations,
  asMove,
  keyOf,
} from './position.js'
import {
  documentFor,
  stateOf,
  pathTo,
  lineOf,
  append,
  recordMoves,
  changeCapture,
  promote,
  prune,
  grade,
} from './notation.js'
import {
  loadValue,
  saveValue,
  restored,
  bookRows,
  addBook,
  saveGame,
  getGame,
  listGames,
  starGame,
  deleteGame,
} from './library.js'
import { modelKey, selectedModel, models } from './models.js'
import {
  mirror,
  conflicts,
  darkEvent,
  correctDark,
  perspectiveOf,
  metadataOf,
  takeEvaluation,
  chooseEvaluation,
} from './records.js'
import { useStudyTools } from './studyTools.js'
import { loadPrefs, savePrefs, createJournal } from './workbench.js'
import {
  bound,
  decisionPlan,
  timePlan,
  readPlan,
  playingPlan,
  prediction,
  responseBranch,
  hit,
} from './thinking.js'
import { createEngine } from './engine.js'
import { depthLimitMs, isOpponentTurn, ownSideFor } from './analysisPolicy.js'
import {
  analysisKey,
  clearAnalysis,
  countAnalysis,
  makeAnalysisEntry,
  readAnalysis,
  storeAnalysis,
  usableAnalysis,
} from './analysisLibrary.js'
import { logicalThreads, numericSettings } from './hardware.js'

import { lessons } from './lessons.js'
import { useLink } from './useLink.js'
import { useLab } from './useLab.js'
import { useSources } from './useSources.js'
import { libraryV3, chooseOpening } from './opening.js'
import { useArchive } from './useArchive.js'

export function useStudio() {
  const prefs = reactive({
    ...{
      variant: 'jieqi',
      xiangqiModel: 'pika-next',
      jieqiModel: 'jieqi',
      theme: 'auto',
      surface: 'maple',
      style: 'ink',
      coords: true,
      guide: true,
      arrows: true,
      sound: false,
      threads: 2,
      hash: 64,
      mode: 'time',
      ms: 1100,
      depth: 16,
      depthSeconds: 10,
      autoDepthMs: 5000,
      pv: 3,
      auto: true,
      analyzeOpponent: false,
      analysisLibrary: false,
      reviewMs: 450,
      reveal: 'random',
      hz: 12,
      reader: 'auto',
      gap: 210,
      clock: 0,
      inc: 0,
      book: false,
      autoCollectGames: true,
      blind: false,
    },
    ...loadPrefs(windows),
  })
  if (!['jieqi', 'xiangqi'].includes(prefs.variant)) prefs.variant = 'jieqi'
  Object.assign(prefs, numericSettings(prefs))
  const s = reactive({
    compact: false,
    roundPlan: null,
    lowPowerHold: false,
    analysisFilter: false,
    ponder: {
      move: '',
      label: '',
      reason: '',
      active: false,
      hits: 0,
      misses: 0,
    },
    own: 'red',
    unsaved: 0,
    thermal: 'normal',
    queuedEngine: '',
    solved: loadValue('solved', {}),
    doc: restored(prefs.variant),
    tab: 'analysis',

    selected: -1,
    flipped: false,
    modal: '',
    text: '',
    toast: '',
    toastError: false,

    ai: 'off',
    editing: null,
    brush: 'R',
    pending: null,
    captureReview: null,
    preview: null,
    review: null,
    book: loadValue('book', {}),
    banks: loadValue('books-v3', libraryV3(loadValue('book', {}))),
    previousBank: null,
    shelf: [],
    query: '',
    form: {},
    training: null,
    autoReplay: false,

    showTools: false,
    playClock: { red: 0, black: 0, active: false, paused: false },
    analysisMode: '',
    analysisHit: false,
    analysisCount: 0,
  })
  const pos = computed(() => stateOf(s.doc))
  const current = computed(() => s.doc.nodes[s.doc.cursor])
  const line = computed(() => lineOf(s.doc))
  const activePos = computed(() => s.editing || s.preview?.p || pos.value)
  const book = computed(() =>
    windows ? bookRows(pos.value, s.book) : sources.rows.value,
  )
  function commitBanks(next, title) {
    if (!saveValue('books-v3', next)) {
      notify('开局库容量不足，本次写入已取消', true)
      return false
    }
    s.previousBank = { state: s.banks, title }
    s.banks = next
    notify(title)
    return true
  }
  function undoBank() {
    const last = s.previousBank
    if (!last) return
    if (saveValue('books-v3', last.state)) {
      s.banks = last.state
      s.previousBank = null
      notify('已撤回上次棋库操作')
    } else notify('暂时无法恢复开局库', true)
  }
  // 玩家在棋盘上点选一枚子后，可限定只比较这枚子的合法走法。
  function inspectSquare(i, kind = 'from') {
    if (i < 0 || !playable()) return
    const p = pos.value
    const options =
      kind === 'from'
        ? destinations(p, i).map((j) => asMove(i, j))
        : moves(p).filter((m) => (parseMove(m)[1] === i) === (kind === 'to'))
    if (!options.length) return notify('指定范围内没有合法着法')
    s.selected = -1
    stopSearch()
    runSearch(true, { only: options }, true)
  }
  function analysePiece() {
    inspectSquare(s.selected)
  }
  const targets = computed(() =>
    s.selected < 0 ? [] : destinations(activePos.value, s.selected),
  )
  const check = computed(() => inCheck(pos.value))
  const variant = computed(() => s.doc.variant)
  const playerAI = () => s.ai === 'both' || s.ai === pos.value.turn
  let toastTimer = 0,
    replayTimer = 0,
    saveTimer = 0,
    aiTimer = 0,
    clockTimer = 0,
    clockBase = 0,
    job = 0,
    reviewId = 0,
    analysisWriteWarned = false,
    disposed = false
  // 这是当前工作台的状态，不随自动存档或用户偏好恢复。打谱区实际落子、跳步或明确分析才激活。
  let localReady = false
  const journal = createJournal()
  const trace = (topic, data = {}) => {
    if (!prefs.diagnostic) return
    journal.record(
      {
        doc: s.doc.id,
        variant: variant.value,
        engine: e.model,
        turn: pos.value.turn,
        side: mySide.value,
        frame: link.ui.latestSeq,
        geometry: link.ui.geometry,
        route: link.ui.route,
        ply: s.doc.cursor,
        signal: link.ui.phase,
        mode: link.ui.mode || 'local',
      },
      topic,
      data,
    )
  }
  function exportJournal() {
    return safe(async () => {
      const ok = await native('save', {
        text: journal.json(),
        name: '棋眸-本机诊断.json',
      })
      if (ok) notify('已导出脱敏诊断')
    })
  }
  const engine = createEngine(native, prefs, {
    trace,
    nativeClock: !windows,
    threadLimit: () =>
      s.thermal === 'critical'
        ? 1
        : s.thermal === 'serious'
          ? 2
          : logicalThreads(),
    ready: () => {
      s.lastEngine = ''
    },
    failed: () => {
      if (s.lastEngine && s.lastEngine !== model.value.id) {
        const previous = s.lastEngine
        s.lastEngine = ''
        prefs[modelKey(variant.value)] = previous
        engine.standby(variant.value, true)
        notify('新引擎握手失败，已恢复原引擎', true)
        refresh()
      }
    },
    keepAlive: () =>
      !!(
        link?.control.armed.value &&
        link.ui.mode === 'live' &&
        !link.ui.paused
      ),
    onDisconnect: () => {
      // 走棋授权针对窗口，引擎断开只撤销旧搜索；重新握手后由走棋模块重新绑定当前局面。
      link?.control.hold('引擎重连中，恢复后自动复核')
      if (s.ponder.active) resetPrediction('引擎重连，预测已撤销')
    },
  })
  const e = engine.ui
  const model = computed(() => selectedModel(variant.value, prefs))
  function changeEngine(id) {
    const mode = variant.value
    if (id === model.value.id || !models[mode].some((m) => m.id === id)) return
    if (s.review || s.training || s.preview) return
    if (
      link.control.posting() ||
      link.control.expectedMove() ||
      link.control.once.value
    ) {
      s.queuedEngine = id
      return notify('上一手确认后切换引擎')
    }
    s.lastEngine = model.value.id
    link.control.hold('更换引擎，握手后复核当前局面')
    stopSearch()
    prefs[modelKey(mode)] = id
    engine.standby(mode, true)
    if (link.ui.mode === 'live' && link.ui.locked && link.ui.known)
      engine.wake(mode)
    refresh()
    notify('已切换至 ' + model.value.name)
  }
  const evalOf = computed(() => {
    if (skippedOpponent.value) return null
    if (
      e.fen === current.value.fen &&
      !['scout', 'forecast'].includes(e.role)
    ) {
      if (e.live[0] && !e.best)
        return { ...e.live[0], move: e.live[0].pv[0], live: true }
      if (e.pv[0]) return { ...e.pv[0], move: e.best || e.pv[0].pv[0] }
      // 新一轮搜索只展示最终结果。不要回退到上一次保存的评分，否则评分
      // 与候选会短暂来自不同轮次。
      if (e.best || e.phase === 'thinking' || e.phase === 'stopping')
        return null
    }
    return current.value.score?.model === e.model ? current.value.score : null
  })
  // 等待应手或预测时只在分数条延续最近实盘估值，并明确标成上手。主推荐不会借用历史结果。
  const meterScore = computed(() => {
    if (s.editing || s.training || s.preview || (s.review && !s.review.auto))
      return null
    if (evalOf.value) return { ...evalOf.value, previous: false }
    const at = current.value
    if (at.score?.model === e.model) return { ...at.score, previous: false }
    if (windows) {
      // 对手回合可能跳过分析。只沿当前变着回溯，不跨棋局或借用其他引擎的分数。
      let node = at
      while (node.parent >= 0 && node.move) {
        node = s.doc.nodes[node.parent]
        if (node.score?.model === e.model)
          return { ...node.score, previous: true }
      }
      return null
    }
    if (
      link.ui.mode &&
      at.parent >= 0 &&
      at.move &&
      !at.reveal &&
      !at.capture &&
      !at.pair
    ) {
      const prior = s.doc.nodes[at.parent]?.score
      if (prior?.model === e.model && !prior.mate)
        return { ...prior, previous: true }
    }
    return null
  })
  const result = computed(() => {
    if (s.doc.result !== '*' && !current.value.children.length)
      return s.doc.result === '1-0'
        ? '红方胜'
        : s.doc.result === '0-1'
          ? '黑方胜'
          : '和棋'
    const p = pos.value
    if (!hasMove(p))
      return team(opp(p.turn)) + '胜 · ' + (check.value ? '将死' : '困毙')
    if (p.half >= 120) return '和棋 · 六十回合未吃子'
    const path = pathTo(s.doc),
      same = path.filter(
        (id) =>
          s.doc.nodes[id].fen.split(' ').slice(0, 4).join(' ') ===
          current.value.fen.split(' ').slice(0, 4).join(' '),
      )
    if (same.length >= 3) {
      // 日常练习用三次同局面和单方连续将军判定；复杂长捉交由用户按赛事棋例复核。
      const cycle = path
        .slice(path.indexOf(same.at(-3)) + 1)
        .map((i) => stateOf(s.doc, i))
      const checks = ['red', 'black'].filter((color) =>
        cycle.filter((p) => p.turn === color).every((p) => inCheck(p)),
      )
      return checks.length === 1
        ? team(checks[0]) + '胜 · 对方长将'
        : '和棋 · 三次重复'
    }
    return ''
  })
  function notify(text, error = false) {
    s.toast = String(text)
    s.toastError = error
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => (s.toast = ''), error ? 5300 : 2600)
  }
  async function safe(action) {
    try {
      return await action()
    } catch (err) {
      notify(err?.message || String(err), true)
      return null
    }
  }
  function persist() {
    if (s.training || link.ui.mode) return
    if (!saveValue('last:' + variant.value, s.doc))
      notify('自动保存空间不足，请导出棋谱', true)
  }
  watch(
    prefs,
    () => {
      if (!savePrefs(prefs, windows) && !s.prefError) {
        s.prefError = true
        notify('偏好未能写入，当前会话仍可使用', true)
      }
    },
    { deep: true },
  )
  watch(
    () => [
      s.doc.cursor,
      s.doc.id,
      s.doc.date,
      current.value.comment,
      current.value.mark,
      current.value.score,
      s.doc.result,
      s.doc.title,
      s.doc.players.red,
      s.doc.players.black,
    ],
    () => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(persist, 320)
    },
  )
  watch(
    () => s.doc.cursor,
    () => {
      if (s.preview?.detached && link.ui.mode) return
      s.selected = -1
      s.preview = null
    },
  )
  function saveScore(node, entry, m) {
    if (!entry) return
    node.score = {
      model: e.model,
      cp: entry.cp,
      mate: entry.mate,
      depth: entry.depth,
      move: m || entry.pv[0],
      pv: entry.pv.slice(0, 20),
    }
  }
  function stopSearch(reset = true, keepResult = false) {
    // 连线遮挡、断流和暂停只应停止实盘搜索。停止补评由 stopReview 负责。
    if (s.review?.auto) return
    clearTimeout(aiTimer)
    ++job
    resetPrediction()
    lastAnswer = null
    s.analysisFilter = false
    engine.cancel(reset, keepResult)
    s.analysisMode = ''
    s.analysisHit = false
  }
  function stopReview() {
    if (!s.review) return
    ++reviewId
    s.review = null
    stopSearch()
  }
  function stopReplay() {
    s.autoReplay = false
    clearInterval(replayTimer)
  }
  function quiesce() {
    localReady = false
    stopReview()
    stopReplay()
    stopSearch()
    if (s.modal === 'capture') s.modal = ''
    s.captureReview = null
    s.ai = 'off'
    s.playClock.active = false
    s.preview = null
    s.pending = null
    s.selected = -1
    s.training = null
    s.editing = null
  }
  function shouldAuto() {
    return (
      (!s.playClock.active || !s.playClock.paused) &&
      !s.autoReplay &&
      !s.editing &&
      !s.training &&
      !s.review &&
      !s.pending &&
      !s.captureReview &&
      (!s.preview || s.preview.detached) &&
      !disposed &&
      !link.ui.paused &&
      (!link.ui.mode ||
        (link.ui.known &&
          link.ui.locked &&
          link.ui.phase === 'locked' &&
          !link.ui.manual &&
          !link.ui.pending &&
          !link.series.state.triggered &&
          !link.series.state.checkingButton)) &&
      !result.value
    )
  }
  const handPlan = computed(() =>
    timePlan(s.roundPlan || link.ui.profileClock || prefs),
  )
  const sessionKey = () =>
    [
      link.ui.session,
      s.doc.id,
      s.doc.variant,
      model.value.id,
      link.control.side.value,
      prefs.threads,
      prefs.hash,
      prefs.pv,
    ].join('|')
  let lastAnswer = null,
    branch = null,
    stoppedAt = '',
    handId = 0
  const anchored = () => s.doc.id + '/' + s.doc.cursor + '/' + current.value.fen
  const autoHand = () =>
    link.control.armed.value &&
    !link.control.once.value &&
    !link.ui.estimated &&
    link.control.side.value === pos.value.turn
  function remember(answer, node = current.value) {
    if (!answer) return
    saveScore(node, answer.main, answer.move)
    lastAnswer = { answer, anchor: anchored(), context: sessionKey() }
  }
  function resetPrediction(reason = '') {
    branch = null
    Object.assign(s.ponder, { move: '', label: '', reason, active: false })
  }
  function endRead() {
    if (
      e.role === 'read' &&
      e.fen === current.value.fen &&
      !s.review &&
      !s.training &&
      !s.analysisFilter &&
      e.pv[0]
    )
      saveScore(current.value, e.pv[0])
  }
  function rememberAnalysis(key, modelId, variantName, answer) {
    const entry = makeAnalysisEntry({
      key,
      model: modelId,
      variant: variantName,
      answer,
    })
    if (!entry) return
    storeAnalysis(entry)
      .then(() => countAnalysis())
      .then((count) => {
        s.analysisCount = count
      })
      .catch(() => {
        if (analysisWriteWarned) return
        analysisWriteWarned = true
        notify('本地局面库写入失败，请检查浏览器存储空间', true)
      })
  }
  async function refreshAnalysisCount() {
    try {
      s.analysisCount = await countAnalysis()
    } catch {
      s.analysisCount = 0
    }
  }
  async function clearAnalysisCache() {
    try {
      await clearAnalysis()
      s.analysisCount = 0
      if (s.analysisHit) s.analysisMode = ''
      s.analysisHit = false
      notify('已清空本地局面库')
    } catch {
      notify('无法清空本地局面库', true)
    }
  }
  async function runSearch(
    force = false,
    extra = {},
    manual = false,
    recompute = false,
  ) {
    if (!shouldAuto() || link.control.once.value || link.control.expectedMove())
      return
    if (!link.ui.mode) {
      if (force || playerAI()) localReady = true
      if (!localReady) return
    }
    const linked = link.ui.mode === 'live',
      player = playerAI()
    const decision = linked && autoHand()
    const p = pos.value,
      at = toFen(p)
    if (!manual && stoppedAt === anchored() && !player && !decision) return
    if (link.control.held.value && !link.ui.estimated) return
    if (
      decision &&
      !extra.only &&
      (engine.running('move', at) || e.delivery?.fen === at)
    )
      return
    if (branch && !manual) return
    if (!force && !prefs.auto && !player && !decision) return
    const ownOnly =
      windows || link.control.armed.value
        ? !prefs.analyzeOpponent
        : prefs.myOnly
    if (!player && !decision && !manual && ownOnly && opponentTurn.value) {
      if (linked && e.phase === 'off') engine.wake(variant.value)
      return
    }
    const token = ++job,
      doc = s.doc,
      index = doc.cursor,
      node = current.value
    const ok = () =>
      token === job &&
      doc === s.doc &&
      index === doc.cursor &&
      at === current.value.fen &&
      !disposed
    if (player && prefs.book) {
      // 只有明确启用用库的本地电脑会等一次磁盘查询。云库、拆棋和外部托管不走此路径。
      if (!windows && !extra.bookChecked && sources.disk.value) {
        s.analysisMode = '查询本机棋库'
        sources.readForPlayer().then(() => {
          if (ok() && playerAI() && shouldAuto())
            runSearch(force, { ...extra, bookChecked: true }, manual)
        })
        return
      }
      const chosen = windows
        ? book.value.find((b) => b.own && b.priority > 0)
        : chooseOpening(book.value, prefs.bookPolicy)
      if (chosen) {
        aiTimer = setTimeout(() => {
          if (ok() && playerAI() && shouldAuto()) move(chosen.move, 'book')
        }, 280)
        return
      }
    }
    const settings = windows
      ? {
          mode: prefs.mode,
          depth: prefs.depth,
          ms: prefs.ms,
          pv: player ? 1 : prefs.pv,
          role: decision ? 'move' : player ? 'ai' : 'read',
        }
      : decision
        ? decisionPlan(p, prefs, s.roundPlan || link.ui.profileClock)
        : player
          ? playingPlan(
              prefs,
              s.playClock.active ? s.playClock[p.turn] * 1000 : Infinity,
            )
          : readPlan(prefs)
    if (windows && (player || decision) && settings.mode === 'infinite')
      settings.mode = 'time'
    if (windows && settings.mode === 'depth')
      settings.finishMs = depthLimitMs(prefs, decision)
    else if (windows && decision) settings.finishMs = +settings.ms + 1000
    if (windows && player && s.playClock.active)
      settings.ms = Math.min(
        settings.ms,
        Math.max(100, (s.playClock[p.turn] * 1000) / 14),
      )
    Object.assign(settings, extra)
    if (decision && !windows) settings.hand = sessionKey() + '|' + anchored()
    s.analysisFilter = !!extra.only
    s.analysisMode = extra.only
      ? '限定搜索'
      : player
        ? '电脑思考'
        : decision
          ? '我方思考'
          : '局面分析'
    // 本地人机与试走视角只使用行棋者可知的暗吃。实际连线用所执一方的可见局面。
    if (s.ai !== 'off' && p.variant === 'jieqi')
      settings.engineFen = toFen(perspectiveOf(p, p.turn))
    // 本地局面库只参与独立的分析或本地电脑对局。托管、后台预测和有限制的搜索必须取得
    // 当前任务的真实引擎回执，否则会绕开步时限制，并使原生层无法核对落子凭据。
    const cacheable =
      !extra.only &&
      !decision &&
      !link.control.armed.value &&
      !link.control.arming.value &&
      !s.training &&
      !s.review
    const modelId = model.value.id
    const cacheKey =
      cacheable && prefs.analysisLibrary
        ? analysisKey(p, modelId, {
            ...settings,
            resources: [
              prefs.threads,
              prefs.hash,
              prefs.tuning?.[modelId] || {},
            ],
          })
        : ''
    s.analysisHit = false
    if (cacheKey && !recompute) {
      let entry = null
      try {
        entry = usableAnalysis(await readAnalysis(cacheKey), {
          key: cacheKey,
          p,
          model: modelId,
          pv: model.value.multi ? settings.pv : 1,
        })
      } catch {
        // 未开放本机存储或读取失败时，按原来的搜索方案继续。
      }
      if (
        !ok() ||
        !shouldAuto() ||
        modelId !== model.value.id ||
        link.control.armed.value ||
        link.control.arming.value
      )
        return
      if (entry && prefs.analysisLibrary) {
        engine.present(p, entry)
        s.analysisMode = '本地局面库'
        s.analysisHit = true
        saveScore(node, entry.pv[0], entry.move)
        if (player && playerAI()) {
          aiTimer = setTimeout(() => {
            if (ok() && playerAI() && shouldAuto()) move(entry.move, 'engine')
          }, 135)
        }
        return
      }
    }
    settings.newGame = handId !== doc.id
    handId = doc.id
    engine.search(p, settings).then((answer) => {
      if (!ok()) return
      s.analysisMode = extra.only ? '限定搜索' : ''
      if (!answer) {
        if (player) {
          s.ai = 'off'
          notify(e.detail || '电脑停止思考，已切换回手动走棋', true)
        }
        return
      }
      if (!extra.only) remember(answer, node)
      if (cacheKey && prefs.analysisLibrary && answer.main)
        rememberAnalysis(cacheKey, modelId, p.variant, answer)
      if (player && playerAI() && shouldAuto()) {
        aiTimer = setTimeout(() => {
          if (ok() && playerAI() && shouldAuto()) move(answer.move, 'engine')
        }, 100)
      }
    })
  }
  function ensureDecision(reason) {
    if (
      !link.control.armed.value ||
      link.control.once.value ||
      link.control.expectedMove()
    )
      return
    if (reason === 'armed') {
      stoppedAt = ''
      engine.clearHand()
    }
    if (autoHand()) {
      if (
        engine.running('move', current.value.fen) ||
        e.delivery?.fen === current.value.fen
      )
        return
    } else if (branch || engine.running('read', current.value.fen)) return
    refresh(true)
  }
  function refresh(force = false) {
    stopSearch()
    engine.standby(variant.value)
    runSearch(force)
  }
  function predictionAllowed() {
    return (
      !windows &&
      prefs.background &&
      !s.lowPowerHold &&
      link.control.armed.value &&
      !link.control.held.value &&
      !link.control.once.value &&
      link.actionable.value &&
      !result.value &&
      !link.control.expectedMove() &&
      shouldAuto()
    )
  }
  function beforeFollow() {
    const answer =
      lastAnswer?.context === sessionKey() && lastAnswer.anchor === anchored()
        ? lastAnswer.answer
        : null
    const before = pos.value
    endRead()
    return {
      before,
      answer,
      expected: link.control.expectedMove(),
      direction: link.control.side.value,
      index: s.doc.cursor,
    }
  }
  function prepareReply(p, next) {
    if (next.move) {
      const forecast = {
        ...next,
        context: sessionKey(),
        index: s.doc.cursor,
        claim: '',
      }
      branch = forecast
      const token = ++job
      const label = notation(p, next.move)
      Object.assign(s.ponder, {
        active: true,
        move: next.move,
        label,
        reason: '等待对方应手',
      })
      s.analysisMode = '后台思考'
      link.event('后台思考 · 预计 ' + label)
      const result = engine.search(next.p, {
        mode: 'infinite',
        role: 'forecast',
        pv: 1,
        detail: '预计 ' + label,
      })
      forecast.task = e.task
      result.then((value) => {
        if (token !== job || branch !== forecast || disposed) return
        const valid =
          value &&
          forecast.claim === anchored() &&
          forecast.fen === current.value.fen &&
          forecast.context === sessionKey() &&
          link.control.armed.value &&
          autoHand()
        branch = null
        s.analysisMode = ''
        if (valid) {
          remember(value)
          resetPrediction('已按命中结果取招')
        } else {
          resetPrediction('后台分支已撤销')
          engine.renew()
          if (shouldAuto() && !link.control.held.value) runSearch()
        }
      })
      return
    }
  }
  function afterFollow(proof, steps, soft) {
    const { before, answer, expected, direction, index } = proof
    const p = pos.value
    if (branch && !branch.scout) {
      const prev = branch
      const matches =
        predictionAllowed() &&
        prefs.fastHit &&
        prev.index === index &&
        e.task === prev.task &&
        hit(prev, {
          steps,
          before: toFen(before),
          position: p,
          uncertain: soft,
          context: sessionKey(),
        })
      if (matches) {
        prev.claim = anchored()
        s.ponder.active = false
        s.ponder.hits++
        s.ponder.reason = '预测命中，正在取正式着法'
        s.analysisMode = '预测命中'
        link.event(s.ponder.reason)
        engine.promote(prev.task, prev.fen, handPlan.value.minMs).then((ok) => {
          if (!ok && branch === prev && prev.claim === anchored()) {
            resetPrediction('命中未能取回终值，已转普通手')
            refresh()
          }
        })
        return
      }
      if (
        steps[0]?.uci === prev.move &&
        p.turn === direction &&
        !soft &&
        !prefs.fastHit &&
        prev.fen === toFen(p)
      ) {
        s.ponder.hits++
        link.event('预测命中，仍按本手方案用时')
      } else {
        s.ponder.misses++
        trace('预测失效')
        link.event('实际局面与预测不同，按真盘重新思考')
      }
    }
    stopSearch()
    if (
      !soft &&
      predictionAllowed() &&
      steps.length === 1 &&
      before.turn === direction &&
      p.turn !== direction &&
      expected === steps[0].uci &&
      answer?.move === expected
    ) {
      const history = pathTo(s.doc, index).map((i) => keyOf(stateOf(s.doc, i)))
      const next = prediction(before, answer, p, history)
      if (next.move) return prepareReply(p, next)
      if (next.scout) {
        // 部分内核不输出 ponder。若我方刚翻子，旧主线也已经失效，先从已确认的 P1 独立短算对方选择。
        // 不往实战节点写分，不以此结果落子。对手先走则按真盘正常计时。
        const token = ++job
        const scout = {
          scout: true,
          index: s.doc.cursor,
          context: sessionKey(),
          from: anchored(),
        }
        branch = scout
        Object.assign(s.ponder, {
          active: true,
          move: '',
          label: '寻找应手',
          reason: '以新局面估计对手选择',
        })
        s.analysisMode = '寻找应手'
        trace('估计应手')
        engine
          .search(p, {
            role: 'scout',
            pv: 1,
            mode: 'time',
            ms: 240,
            finishMs: 240,
            engineFen: toFen(perspectiveOf(p, p.turn)),
          })
          .then((choice) => {
            if (token !== job || branch !== scout || disposed) return
            branch = null
            s.analysisMode = ''
            const ready =
              choice &&
              scout.from === anchored() &&
              scout.context === sessionKey() &&
              predictionAllowed()
            const candidate = ready
              ? responseBranch(p, choice.move, history)
              : { reason: '实盘变化，等待确认' }
            if (candidate.move) return prepareReply(p, candidate)
            resetPrediction(candidate.reason)
            engine.clearResult()
            if (shouldAuto() && !link.control.held.value) runSearch()
          })
        return
      }
      s.ponder.reason = next.reason
      link.event(next.reason)
    }
    runSearch()
  }
  function toggleSearch() {
    if (s.review) return stopReview()
    if (
      s.editing ||
      s.training ||
      s.pending ||
      s.autoReplay ||
      link.control.once.value
    )
      return
    if (!windows && link.control.armed.value) {
      if (autoHand())
        return notify('本手正在托管，可选择立即出招或关闭自动走棋')
      if (link.control.expectedMove()) return notify('正在等待投屏确认')
      // 主动查看对手实盘时，暂停这一条预测。下一手仍按用户的后台偏好继续，不撤销托管。
      if (branch) {
        stopSearch()
        runSearch(true, {}, true)
        return
      }
    }
    if (
      e.phase === 'thinking' ||
      e.phase === 'stopping' ||
      e.phase === 'booting' ||
      e.phase === 'recovering'
    ) {
      if (e.phase === 'stopping') return
      stoppedAt = anchored()
      endRead()
      stopSearch(false, true)
      s.ai = 'off'
      return
    }
    if (result.value) return notify(result.value)
    if (link.ui.mode && !link.ui.known) return notify('请选择轮到哪方走棋')
    stoppedAt = ''
    runSearch(true, {}, true, s.analysisHit)
  }
  function forceNow() {
    if (
      e.phase !== 'thinking' ||
      ['scout', 'forecast'].includes(e.role) ||
      link.control.expectedMove()
    )
      return
    if (
      e.role === 'move' &&
      !windows &&
      link.control.armed.value &&
      link.ui.route !== 'window'
    )
      link.returnToSource()
    engine.finishNow()
  }
  function backgroundChanged() {
    if (branch && (!prefs.background || s.lowPowerHold) && !branch.claim)
      refresh()
  }
  function emergency() {
    link.control.off('已紧急停止')
    link.series.stop('已紧急停止')
    stopSearch()
    s.ai = 'off'
    stoppedAt = anchored()
    notify('自动走棋和续盘已停止')
  }
  function excludeTop() {
    if (!playable() || !evalOf.value?.move) return
    const allowed = moves(pos.value).filter((m) => m !== evalOf.value.move)
    if (!allowed.length) return notify('只有一种合法着法')
    stopSearch()
    runSearch(true, { only: allowed }, true)
  }

  function startAi(color) {
    if (link.ui.mode || s.editing || s.pending || s.training) return
    if (result.value && color !== 'off')
      return notify('当前棋局已结束，请新建棋局')
    s.ai = color
    if (color === 'red' || color === 'black') s.own = opp(color)
    s.modal = ''
    stopReview()
    stopReplay()
    if (color !== 'off' && prefs.clock && !s.playClock.active) resetClock()
    if (color === 'red') s.flipped = true
    if (color === 'black') s.flipped = false
    refresh()
  }
  function newDocument(doc, flipped = false, analyse = true) {
    quiesce()
    if (prefs.variant !== doc.variant) {
      if (!windows) {
        saveValue('timing:' + prefs.variant, timePlan(prefs))
        Object.assign(
          prefs,
          timePlan(loadValue('timing:' + doc.variant, prefs)),
        )
      }
      saveValue('reader:' + prefs.variant, prefs.reader)
      prefs.reader = loadValue('reader:' + doc.variant, 'auto')
    }
    s.doc = doc
    s.own = flipped ? 'black' : 'red'
    s.roundPlan = null
    s.queuedEngine = ''
    stoppedAt = ''
    s.ponder.hits = s.ponder.misses = 0
    prefs.variant = doc.variant
    s.flipped = flipped
    s.modal = ''
    s.showTools = false
    engine.standby(doc.variant)
    if (analyse) {
      localReady = !link.ui.mode
      refresh()
    }
    persist()
  }
  const unsent = new Map()
  function retryArchive() {
    for (const doc of [...unsent.values()]) archive(doc, true)
  }
  async function archive(doc = s.doc, explicit = false) {
    if (
      !explicit &&
      (!prefs.autoCollectGames || doc.nodes.length < 2 || s.training)
    )
      return
    try {
      await saveGame(doc)
      unsent.delete(doc.id)
      s.unsaved = unsent.size
      if (explicit) notify('已保存到本机棋谱库')
    } catch {
      unsent.set(doc.id, JSON.parse(JSON.stringify(doc)))
      s.unsaved = unsent.size
      notify('棋谱库暂不可用，点击底栏可以重试保存', true)
    }
  }
  function leave() {
    persist()
    if (link.ui.mode) link.stop()
    else if (!s.training) archive()
  }
  function changeMode(type) {
    if (type === variant.value) return
    if (link.ui.mode) {
      link.switchVariant(type)
      return
    }
    leave()
    newDocument(restored(type), false, false)
    s.tab = 'analysis'
    link.syncReader()
  }
  function create(type, ai = 'off', sideDown = 'red') {
    leave()
    newDocument(documentFor(initial(type)), sideDown === 'black', false)
    s.tab = 'analysis'
    s.ai = ai
    if (ai === 'red' || ai === 'black') s.own = opp(ai)
    resetClock()
    link.syncReader()
    refresh()
  }
  function resetClock() {
    const seconds = prefs.clock * 60
    Object.assign(s.playClock, {
      red: seconds,
      black: seconds,
      active: seconds > 0,
      paused: false,
    })
    clockBase = performance.now()
  }
  function tick() {
    const now = performance.now(),
      dt = Math.max(0, (now - clockBase) / 1000)
    clockBase = now
    if (
      !s.playClock.active ||
      s.playClock.paused ||
      s.editing ||
      s.training ||
      s.review ||
      link.ui.mode ||
      result.value
    )
      return
    const who = pos.value.turn
    if ((s.playClock[who] = Math.max(0, s.playClock[who] - dt)) === 0) {
      s.doc.result = who === 'red' ? '0-1' : '1-0'
      s.ai = 'off'
      s.playClock.active = false
      stopSearch()
      notify(team(who) + '超时')
    }
  }
  function pauseClock() {
    tick()
    s.playClock.paused = !s.playClock.paused
    if (s.playClock.paused) stopSearch()
    else refresh()
  }
  function playable() {
    return (
      !link.ui.mode &&
      !s.editing &&
      !s.preview &&
      !s.pending &&
      !playerAI() &&
      !s.review &&
      !s.autoReplay &&
      (!s.playClock.active || !s.playClock.paused) &&
      !result.value
    )
  }
  function handleSquare(i) {
    if (s.editing) {
      editCell(i)
      return
    }
    if (s.compact) return
    if (s.preview && !windows) {
      const p = s.preview.p
      if (i === s.selected) {
        s.selected = -1
        return
      }
      if (side(p.cells[i]) === p.turn) {
        s.selected = i
        return
      }
      if (s.selected >= 0) study.trialMove(asMove(s.selected, i))
      return
    }
    if (!playable()) {
      if (s.preview) s.preview = null
      else if (link.ui.mode) notify('跟随中，请先停止连线再编辑本局')
      else if (result.value) notify(result.value)
      return
    }
    const p = pos.value
    if (s.selected === i) {
      s.selected = -1
      return
    }
    if (side(p.cells[i]) === p.turn) {
      s.selected = i
      return
    }
    if (s.selected >= 0) {
      if (legal(p, s.selected, i)) move(asMove(s.selected, i))
      else notify('这一步不符合当前棋规')
    }
  }
  function move(uci, source = 'manual', revealed = '', captured = '') {
    if (link.ui.mode || s.editing || s.review || s.autoReplay || result.value)
      return
    if (source === 'manual' && !playable()) return
    const [from, to] = parseMove(uci),
      p = pos.value
    if (!legal(p, from, to)) return notify('当前局面已变化，未执行这步棋', true)
    if (s.training) return testMove(uci)
    let reveal = revealed,
      capture = captured
    const dark = hidden(p.cells[from]),
      eatDark = hidden(p.cells[to])
    // 同一树节点悔棋重走时保留已经揭晓的事实，不靠反复撤销抽新子。
    const children = current.value.children.map((id) => s.doc.nodes[id])
    const rememberedCapture =
      eatDark && !capture && source === 'manual'
        ? children.find(
            (n) => n.move?.slice(2) === uci.slice(2) && p.pool[n.capture],
          )?.capture || ''
        : ''
    const askReveal = dark && prefs.reveal === 'free'
    if (!s.pending && source === 'manual' && askReveal) {
      s.pending = {
        uci,
        source,
        reveal: '',
        capture: rememberedCapture,
      }
      s.selected = -1
      return
    }
    if (dark && !reveal)
      reveal =
        children.find(
          (n) => n.move?.slice(0, 2) === uci.slice(0, 2) && p.pool[n.reveal],
        )?.reveal || drawPiece(p.pool, p.turn)
    // 被吃暗子的身份不能靠随机猜测。未识别时保留未知。
    if (eatDark && !capture) capture = rememberedCapture
    tick()
    if (result.value) return
    const after = advance(p, uci, reveal, capture)
    s.pending = null
    if (s.playClock.active) s.playClock[p.turn] += Number(prefs.inc || 0)
    endRead()
    recordMoves(
      s.doc,
      [{ uci, reveal, capture, taken: p.cells[to], after }],
      source,
    )
    s.selected = -1
    s.preview = null
    localReady = true
    if (prefs.sound) tickSound(p.cells[to] !== '.')
    if (result.value) {
      stopSearch()
      s.ai = 'off'
      s.playClock.active = false
      notify(result.value)
    } else refresh()
  }
  function acceptFlip() {
    const t = s.pending
    if (!t?.reveal) return
    s.pending = null
    move(t.uci, 'chosen', t.reveal, t.capture)
  }
  function reviewCapture(nodeId = s.doc.cursor) {
    if (
      s.editing ||
      s.review ||
      s.training ||
      s.pending ||
      s.preview ||
      link.control.armed.value ||
      link.series.state.armed ||
      s.modal ||
      s.ai !== 'off' ||
      variant.value !== 'jieqi'
    )
      return false
    const node = s.doc.nodes[nodeId]
    if (!node || node.parent < 0 || node.pair || !node.move) return false
    const before = stateOf(s.doc, node.parent)
    const [, to] = parseMove(node.move)
    if (!hidden(before.cells[to]) || !hidden(node.taken)) return false
    const victim = opp(before.turn)
    const options = keys(victim)
      .filter((c) => before.pool[c] > 0)
      .map((c) => ({ c, n: before.pool[c] }))
    if (!options.length) return false
    s.captureReview = {
      docId: s.doc.id,
      fen: node.fen,
      nodeId,
      piece: node.capture || null,
      options,
      side: victim,
      label: node.label,
    }
    s.modal = 'capture'
    s.showTools = false
    stopSearch()
    return true
  }
  function confirmCaptureReview() {
    const review = s.captureReview
    if (!review || review.piece === null) return
    if (
      s.doc.id !== review.docId ||
      s.doc.nodes[review.nodeId]?.fen !== review.fen ||
      link.control.armed.value ||
      link.series.state.armed
    ) {
      closeDialog()
      return notify('原记录已改变，未覆盖棋谱', true)
    }
    if (
      review.piece &&
      !review.options.some((option) => option.c === review.piece)
    ) {
      notify('这个棋子已不在可选暗子池中', true)
      return
    }
    try {
      const updated = changeCapture(s.doc, review.nodeId, review.piece || '')
      s.doc.nodes = updated.nodes
      s.doc.date = Date.now()
      s.captureReview = null
      s.modal = ''
      if (link.ui.mode && link.state.value) link.reanchor(stateOf(s.doc))
      persist()
      if (!link.ui.mode) localReady = true
      refresh()
      notify(
        review.piece
          ? '已确认被吃暗子：' + names[review.piece]
          : '已将该吃子记录改为未知',
      )
    } catch (error) {
      notify(error.message || String(error), true)
    }
  }
  let audio
  function tickSound(capture) {
    // 很短的非音乐落子声，不请求麦克风。
    try {
      audio ||= new AudioContext()
      const count = Math.floor(audio.sampleRate * 0.05)
      const buf = audio.createBuffer(1, count, audio.sampleRate),
        pcm = buf.getChannelData(0)
      for (let i = 0; i < count; i++)
        pcm[i] =
          (Math.random() - 0.5) * Math.exp(-i / (capture ? 330 : 170)) * 0.38
      const src = audio.createBufferSource(),
        filter = audio.createBiquadFilter()
      filter.frequency.value = capture ? 960 : 1470
      src.buffer = buf
      src.connect(filter)
      filter.connect(audio.destination)
      src.start()
    } catch {}
  }
  function jump(i, auto = false) {
    if (link.ui.mode || s.editing || s.training || !s.doc.nodes[i] || s.review)
      return
    if (!auto) stopReplay()
    s.pending = null
    s.ai = 'off'
    s.playClock.active = false
    s.preview = null
    s.selected = -1
    if (s.doc.cursor !== i) localReady = true
    s.doc.cursor = i
    refresh()
  }
  function step(direction) {
    if (link.ui.mode || s.editing) return
    const list = line.value
    if (direction === -Infinity) return jump(0)
    if (direction === Infinity) return jump(list.at(-1))
    if (direction < 0) return jump(current.value.parent)
    jump(current.value.children[0])
  }
  function undo() {
    if (
      link.ui.mode ||
      !s.doc.cursor ||
      s.training ||
      s.review ||
      s.pending ||
      s.editing
    )
      return
    const keep = s.ai
    let id = current.value.parent
    if (
      s.ai !== 'off' &&
      s.ai !== 'both' &&
      stateOf(s.doc, id).turn === s.ai &&
      id > 0
    )
      id = s.doc.nodes[id].parent
    jump(id)
    if (keep === 'red' || keep === 'black') {
      s.ai = keep
      if (!playerAI()) refresh()
    }
  }
  function replay() {
    if (s.autoReplay) {
      stopReplay()
      refresh()
      return
    }
    if (
      link.ui.mode ||
      s.review ||
      s.editing ||
      s.training ||
      s.doc.nodes.length < 2
    )
      return
    s.autoReplay = true
    if (!current.value.children.length) jump(0, true)
    else jump(s.doc.cursor, true)
    replayTimer = setInterval(
      () => {
        if (!current.value.children.length) {
          stopReplay()
          refresh()
          return
        }
        jump(current.value.children[0], true)
      },
      Math.max(200, +prefs.replayMs || 1300),
    )
  }
  function retimeReplay() {
    if (!s.autoReplay) return
    stopReplay()
    replay()
  }
  function pushArrow(from, to) {
    if (s.editing || s.preview) return
    const arrows = current.value.arrows || []
    const same = arrows.findIndex((a) => a[0] === from && a[1] === to)
    if (same >= 0) arrows.splice(same, 1)
    else arrows.push([from, to])
    current.value.arrows = arrows.slice(-18)
    s.doc.date = Date.now()
  }
  function edit() {
    if (s.training || s.review || s.pending) return
    if (link.ui.mode) return notify('先停止窗口跟随，再编辑局面')
    quiesce()
    s.modal = ''
    s.tab = 'analysis'
    s.editing = readFen(toFen(pos.value), variant.value)
    s.undoEdit = []
    s.redoEdit = []
    s.brush = 'R'
  }
  const editIssues = computed(() => conflicts(s.editing))
  function rememberEdit() {
    if (!s.editing) return
    s.undoEdit.push(JSON.parse(JSON.stringify(s.editing)))
    s.undoEdit = s.undoEdit.slice(-80)
    s.redoEdit = []
  }
  function editorAction(cmd) {
    if (!s.editing) return
    if (cmd === 'undo' || cmd === 'redo') {
      const from = cmd === 'undo' ? s.undoEdit : s.redoEdit
      const to = cmd === 'undo' ? s.redoEdit : s.undoEdit
      if (!from.length) return
      to.push(s.editing)
      s.editing = from.pop()
      return
    }
    rememberEdit()
    if (cmd === 'mirror') s.editing = mirror(s.editing)
    if (cmd === 'kings') {
      const p = initial(variant.value)
      p.cells = p.cells.map((c, i) => (i === 4 ? 'k' : i === 84 ? 'K' : '.'))
      p.pool = {}
      s.editing = p
    }
    if (cmd === 'red' || cmd === 'black') s.editing.turn = cmd
  }
  function editCell(i) {
    const p = s.editing
    let c = s.brush
    if (c === 'dark') {
      if (!hidden(homeBack(i))) return notify('暗子必须放在开局时的暗子交点')
      c = homeBack(i)
    }
    rememberEdit()
    if (c === 'K' || c === 'k') {
      const a = p.cells.indexOf(c)
      if (a >= 0 && a !== i) p.cells[a] = '.'
    }
    p.cells[i] = p.cells[i] === c ? '.' : c
    if (p.variant === 'jieqi') p.pool = estimatePool(p.cells, p.captured)
  }
  function resetEditor(blank = false) {
    rememberEdit()
    const p = initial(variant.value)
    if (blank) {
      p.cells = Array(90).fill('.')
      p.pool = {}
    }
    s.editing = p
  }
  function finishEdit(save) {
    if (!save) {
      s.editing = null
      refresh()
      return
    }
    const err = validate(s.editing)
    if (err) return notify(err, true)
    const p = readFen(toFen(s.editing), variant.value)
    archive()
    newDocument(documentFor(p, '自设局面'), s.flipped)
  }
  function poolChange(c, delta, known = false) {
    const edit = s.editing || s.form.pool
    if (!edit || edit.variant !== 'jieqi') return
    if (s.editing) rememberEdit()
    const count = edit.pool[c] || 0,
      taken = edit.captured[c] || 0
    if (known) {
      if (taken + delta < 0 || count - delta < 0) return
      edit.captured[c] = taken + delta
      edit.pool[c] = count - delta
    } else edit.pool[c] = Math.min(5, Math.max(0, count + delta))
  }
  function darkCorrection() {
    if (link.ui.mode || s.review || s.training || s.ai !== 'off' || s.editing)
      return
    const event = darkEvent(s.doc, s.doc.cursor)
    if (!event) return
    s.form = event
    s.modal = 'correction'
  }
  function applyCorrection() {
    const f = s.form
    safe(async () => {
      const next = correctDark(s.doc, f.index, f.reveal, f.capture)
      // 校正生成独立棋谱，先成功保存原稿，失败时不能覆盖唯一副本。
      await saveGame(s.doc)
      newDocument(next, s.flipped, false)
      s.tab = 'score'
      notify('已在副本中重算后续着法，原谱保存在棋谱库')
    })
  }
  function bookmark() {
    if (s.preview || s.training || s.review) return
    current.value.bookmark = !current.value.bookmark
    s.doc.date = Date.now()
    notify(current.value.bookmark ? '已添加书签' : '已移除书签')
  }
  function viewEvaluation(index) {
    if (s.review || s.training || link.ui.mode || s.ai !== 'off') return
    stopSearch()
    chooseEvaluation(s.doc, index)
    persist()
    notify('已恢复该次评分，棋谱和分支保持不变')
  }
  function openPool() {
    if (s.training || s.review || s.ai !== 'off')
      return notify('请先结束人机或练习，再查看完整暗池')
    if (link.control.armed.value || link.series.state.armed)
      return notify('校正暗池前请先停止外部操作')
    s.form = { pool: readFen(toFen(pos.value), 'jieqi') }
    s.modal = 'pool'
    if (link.ui.mode) link.pauseForDialog()
    else {
      stopSearch()
      s.ai = 'off'
    }
  }
  function confirmPool() {
    const p = s.form.pool
    const err = validate(p, { strict: !link.ui.mode || link.ui.known })
    if (err) return notify(err, true)
    if (toFen(p) !== current.value.fen) {
      append(s.doc, { label: '调整暗子池', fen: toFen(p), source: 'edit' })
      if (link.ui.mode) link.replacePosition(p)
    }
    closeDialog()
  }
  function showVariation(pv, index = 1) {
    if (!windows) return study.previewMoves(pv, index)
    if (link.ui.mode || s.editing || s.review || s.training) return
    let p = pos.value,
      seq = []
    for (const m of pv) {
      const [a, b] = parseMove(m)
      if (hidden(p.cells[a]) || !legal(p, a, b)) break
      seq.push(m)
      p = advance(p, m)
    }
    if (!seq.length) return notify('候选首步会翻开暗子，无法预知棋种')
    const step = Math.max(0, Math.min(index, seq.length))
    p = pos.value
    for (const m of seq.slice(0, step)) p = advance(p, m)
    s.preview = { p, seq, index: step }
  }
  function keepVariation() {
    if (!s.preview || link.ui.mode) return
    let p = pos.value
    const steps = s.preview.seq.slice(0, s.preview.index).map((uci) => {
      const taken = p.cells[parseMove(uci)[1]]
      p = advance(p, uci)
      return { uci, taken, after: p }
    })
    recordMoves(s.doc, steps, 'pv')
    s.preview = null
    s.tab = 'score'
    refresh()
  }
  function review() {
    if (s.review) {
      stopReview()
      return
    }
    if (link.ui.mode || s.training || s.editing || s.doc.nodes.length < 2)
      return
    return runReview(false)
  }
  async function runReview(auto) {
    const doc = s.doc
    const linked = !!link.ui.mode
    const ids = auto
      ? pathTo(doc).filter((i) => !doc.nodes[i].score)
      : line.value.slice()
    if (!ids.length) return
    quiesce()
    if (!auto) s.tab = 'review'
    const id = ++reviewId
    const reviewMs = prefs.reviewMs
    if (!auto) takeEvaluation(doc, '复盘前', model.value.id, 0)
    s.review = { auto, done: 0, count: ids.length, fail: 0 }
    for (const n of ids) {
      const p = stateOf(doc, n),
        node = doc.nodes[n]
      if (!hasMove(p)) {
        node.score = {
          model: model.value.id,
          cp: p.turn === 'red' ? -30000 : 30000,
          mate: true,
          depth: 0,
          pv: [],
          move: '',
        }
      } else {
        // 短时搜索偶尔只返回着法，没有有效评分。仅为缺评局面重试一次。
        let a
        for (let attempt = 0; attempt < 2; attempt++) {
          a = await engine.search(p, {
            role: 'review',
            mode: 'time',
            ms: reviewMs,
            finishMs: reviewMs,
            pv: 1,
          })
          if (id !== reviewId || doc !== s.doc) return
          if (a?.main || !auto || node.score) break
        }
        if (!auto || !node.score) {
          if (a?.main) saveScore(node, a.main, a.move)
          else s.review.fail++
        }
      }
      s.review.done++
    }
    if (id !== reviewId) return
    const label = auto ? '补评' : '复盘'
    notify(
      s.review.fail
        ? label + '完成，有 ' + s.review.fail + ' 个局面没有评分'
        : label + '完成，共分析 ' + ids.length + ' 个局面',
    )
    takeEvaluation(
      doc,
      model.value.short + ' · ' + reviewMs + ' ms',
      model.value.id,
      reviewMs,
    )
    s.doc.date = Date.now()
    s.review = null
    engine.clearResult()
    persist()
    if (auto && linked) archive(doc)
  }
  const report = computed(() => {
    const list = []
    for (const i of line.value) {
      const n = s.doc.nodes[i]
      const g = grade(s.doc.nodes[n.parent], n)
      if (g)
        list.push({
          ...g,
          idx: i,
          label: n.label,
          number: line.value.indexOf(i),
          best: s.doc.nodes[n.parent]?.score?.move,
        })
    }
    return list
  })
  function exercise(index) {
    if (link.ui.mode || s.review || s.editing) return
    const [board, target] = lessons[variant.value][index]
    const p = readFen(board + ' w - - 0 1', variant.value)
    const backup = s.training?.backup || { doc: s.doc, flipped: s.flipped }
    quiesce()
    s.training = {
      backup,
      index,
      target,
      answer: notation(p, target),
      won: false,
      tries: 0,
      hint: false,
    }
    s.doc = documentFor(p, modeTitle(p.variant) + ' · 一步杀 ' + (index + 1))
    s.flipped = false
    s.modal = ''
    s.tab = 'review'
  }
  function practice(entry) {
    if (link.ui.mode || s.review || !entry?.best) return
    const parent = s.doc.nodes[entry.idx].parent
    const p = stateOf(s.doc, parent)
    if (!legal(p, ...parseMove(entry.best)))
      return notify('该步没有有效参考着法')
    const old = s.doc.cursor
    stopReplay()
    stopSearch()
    s.ai = 'off'
    s.preview = null
    s.playClock.active = false
    s.doc.cursor = parent
    s.training = {
      old,
      target: entry.best,
      answer: notation(p, entry.best),
      tries: 0,
      won: false,
      hint: false,
    }
    s.tab = 'review'
  }
  function testMove(m) {
    const tr = s.training
    s.selected = -1
    if (!tr || tr.won) return
    tr.tries++
    if (tr.card ? study.attempt(m) : m === tr.target) {
      tr.won = true
      tr.hint = true
      if (tr.backup && !tr.card) {
        s.solved[variant.value + tr.index] = true
        saveValue('solved', s.solved)
      }
    } else notify('这步可走，再试试引擎的首选')
  }
  function leavePractice() {
    const n = s.training?.old,
      backup = s.training?.backup
    s.training = null
    if (!windows) s.tab = 'learn'
    if (backup) {
      if (backup.own) s.own = backup.own
      s.doc = backup.doc
      s.flipped = backup.flipped
      refresh()
    } else if (n != null) jump(n)
  }
  function hidePreview() {
    s.preview = null
    s.selected = -1
  }
  function closeDialog() {
    if (s.modal === 'series') return link.series.close(false)
    if (s.modal === 'league') lab.pause()
    const was = s.modal
    s.modal = ''
    if (s.batch) {
      s.batch.cancel = true
      s.batch = null
    }
    s.imported = null
    s.showTools = false
    if (was === 'crop' || was === 'pool') link.resumeDialog()
    if (was === 'capture') {
      s.captureReview = null
      if (!s.editing && !s.training) {
        if (!link.ui.mode) localReady = true
        refresh()
      }
    }
    if (was === 'pool' && !link.ui.mode && !s.editing) refresh()
  }
  function openDialog(name, initialTab = 'settings') {
    s.initialTab = initialTab
    s.showTools = false
    if (s.training && name !== 'help') return notify('请先返回复盘')
    if (s.review && !['log', 'help'].includes(name)) stopReview()
    if (name === 'fen') s.text = toFen(pos.value)
    if (name === 'new' || name === 'ai')
      s.form = {
        type: variant.value,
        ai: name === 'ai' ? 'black' : 'off',
        bottom: 'red',
        clock: prefs.clock,
        inc: prefs.inc,
        reveal: prefs.reveal,
      }
    if (name === 'library') {
      s.batch = null
      s.onlyStar = false
      s.filterVariant = ''
      s.onlyPosition = false
      s.query = ''
      libraryRefresh()
    }
    if (name === 'book')
      s.form = {
        move:
          e.fen === toFen(pos.value) ? e.best || evalOf.value?.move || '' : '',
        title: '',
        priority: 1,
      }
    if (name === 'save')
      s.form = {
        format: 'ICCS',
        docId: s.doc.id,
        public: !windows,
        meta: {
          ...metadataOf(s.doc.meta),
          engine: s.doc.meta?.engine || model.value.short,
          clock:
            s.doc.meta?.clock ||
            (link.ui.mode
              ? '外部时钟未知'
              : prefs.clock
                ? prefs.clock + ' 分 + ' + prefs.inc + ' 秒'
                : '不限时'),
        },
        title: s.doc.title,
        red: s.doc.players.red,
        black: s.doc.players.black,
        result: s.doc.result,
      }
    if (name === 'settings') s.form = JSON.parse(JSON.stringify(prefs))
    if (name === 'import') {
      s.text = ''
      s.imported = null
    }
    s.modal = name
  }
  function applySettings() {
    Object.assign(s.form, numericSettings(s.form, prefs))
    if (windows) s.form.gap = Math.max(160, s.form.gap)
    const reader = prefs.reader !== s.form.reader || prefs.hz !== s.form.hz
    const nextModel = selectedModel(variant.value, s.form).id
    const autoChanged = prefs.auto !== s.form.auto
    const restart =
      prefs.threads !== s.form.threads ||
      prefs.hash !== s.form.hash ||
      nextModel !== model.value.id ||
      JSON.stringify(prefs.tuning) !== JSON.stringify(s.form.tuning)
    if ((restart || reader) && link.control.expectedMove())
      return notify('本手正在等待回读，确认后再改引擎或识别参数')
    if (reader && (link.control.armed.value || link.series.state.armed))
      return notify('先关闭外部操作，再调整识别方式或采样率')
    if (!windows) {
      Object.assign(s.form, timePlan(s.form))
      s.form.aiMs = bound(s.form.aiMs, 100, 120000, 1000)
      s.form.reviewMs = bound(s.form.reviewMs, 100, 60000, 450)
    }
    if (nextModel !== model.value.id) s.lastEngine = model.value.id
    for (const k of Object.keys(prefs))
      if (s.form[k] !== undefined) prefs[k] = s.form[k]
    closeDialog()
    if (!windows) saveValue('timing:' + variant.value, timePlan(prefs))
    if (reader) link.syncReader()
    if (!prefs.auto) link.control.off('自动分析已关闭')
    if (restart) {
      link.control.hold('参数已改变，正在重启引擎')
      stopSearch()
      engine.standby(variant.value, true)
      if (link.ui.mode === 'live' && link.ui.known && link.ui.locked)
        engine.wake(variant.value)
    }
    // 显示、时间模板和后台偏好只影响下一手，切页与修改字号不会重置计时。
    if (
      (windows || restart || reader || autoChanged) &&
      !s.editing &&
      !s.training
    )
      refresh()
    else if (e.role === 'move' && e.phase === 'thinking')
      notify('当前手保持原用时，新的方案从下手生效')
  }
  async function libraryRefresh() {
    try {
      s.shelf = await listGames()
    } catch {
      notify('本机棋谱库暂不可用，仍可导出棋谱文件', true)
    }
  }
  async function loadGame(id) {
    await safe(async () => {
      const item = await getGame(id)
      leave()
      newDocument(item)
      s.tab = 'score'
      link.syncReader()
    })
  }
  async function libraryAction(action, id) {
    await safe(async () => {
      if (action === 'delete') await deleteGame(id)
      else await starGame(id)
      await libraryRefresh()
    })
  }
  function copyFen() {
    return safe(async () => {
      await native('copy', {
        text: toFen(
          perspectiveOf(
            activePos.value,
            s.ai === 'off' ? 'full' : s.ai === 'both' ? 'public' : mySide.value,
          ),
        ),
      })
      notify('已复制 FEN')
    })
  }
  async function bookAction(type, data) {
    await safe(async () => {
      if (type === 'export') {
        await native('save', {
          text: JSON.stringify(s.book, null, 2),
          name: '象棋与揭棋开局库.json',
        })
        return
      }
      const updated = JSON.parse(JSON.stringify(s.book))
      if (type === 'save')
        addBook(
          updated,
          pos.value,
          s.form.move.trim(),
          s.form.title,
          s.form.priority,
        )
      if (type === 'delete') {
        const k = keyOf(pos.value)
        updated[k] = updated[k].filter((r) => r.move !== data)
        if (!updated[k].length) delete updated[k]
      }
      if (type === 'line') {
        let count = 0
        for (const index of line.value.slice(1, 31)) {
          const node = s.doc.nodes[index]
          if (!node.move || node.pair) break
          const at = stateOf(s.doc, node.parent)
          addBook(updated, at, node.move, node.comment || s.doc.title, 1)
          count++
        }
        if (!count) throw Error('没有可导入的连续着法')
        notify('已从当前棋谱导入 ' + count + ' 步')
      }
      if (type === 'import' || type === 'legacy') {
        const input =
          type === 'legacy'
            ? Object.fromEntries(
                JSON.parse(localStorage.getItem('book') || '[]'),
              )
            : JSON.parse(await data.text())
        if (!input || typeof input !== 'object') throw Error('开局库格式不正确')
        const entries = Array.isArray(input)
          ? input.map((r) => [r.fen || r.key, r.moves])
          : Object.entries(input)
        let count = 0
        for (const [k, rows] of entries) {
          const match = k.match(/^(jieqi|xiangqi) (.*)$/)
          const p = readFen(match ? match[2] : k, match ? match[1] : 'jieqi')
          if (validate(p) || !Array.isArray(rows))
            throw Error('开局库中有无法识别的局面')
          for (const r of rows) {
            if (r.allowed === false) continue
            addBook(
              updated,
              p,
              r.move || r.uci_move,
              r.title || r.comment,
              r.priority,
            )
            count++
          }
        }
        notify('已合并 ' + count + ' 条开局着法')
      }
      if (!saveValue('book', updated))
        throw Error('开局库空间不足，请先导出备份')
      s.book = updated
      if (type === 'save') {
        s.form.move = ''
        s.form.title = ''
        notify('着法已加入开局库')
      }
    })
  }
  function changeBranch(id, action) {
    if (link.ui.mode || s.review || s.training) return
    if (action === 'promote') promote(s.doc, id)
    else {
      prune(s.doc, id)
      refresh()
    }
    s.doc.date = Date.now()
    persist()
  }
  const study = useStudyTools({
    s,
    pos,
    variant,
    current,
    evalOf,
    e,
    notify,
    safe,
    getLink: () => link,
    quiesce,
    jump,
    activePos,
    stopSearch,
  })
  const link = useLink({
    trace,
    beforeFollow,
    afterFollow,
    ensureDecision,
    result,
    s,
    prefs,
    pos,
    variant,
    engine,
    notify,
    safe,
    quiesce,
    archive,
    newDocument,
    refresh,
    stopSearch,
    persist,
    runSearch,
  })
  if (windows) {
    // 只跟随本局实际产生的终局，避免打开历史棋谱时自动搜索。
    watch(
      [result, () => s.doc, () => s.doc.cursor, () => s.doc.nodes.length],
      ([end, doc, cursor, size], [, oldDoc, oldCursor, oldSize]) => {
        if (s.review?.auto && (!end || doc !== oldDoc || cursor !== oldCursor))
          stopReview()
        if (
          !end || doc !== oldDoc || !cursor || s.review || s.editing ||
          s.training || s.preview || s.autoReplay || current.value.children.length
        ) return
        // 允许同一局面超时判负，排除在旧棋谱里跳到末手。
        if (cursor !== oldCursor && size <= oldSize && !link.ui.mode) return
        runReview(true)
      },
    )
  }
  // 评分、自动分析和走棋使用同一阵营。本地翻转不会改变原窗口中的我方。
  const files = useArchive({
    s,
    variant,
    link,
    safe,
    notify,
    archive,
    leave,
    newDocument,
    closeDialog,
    libraryRefresh,
  })
  const perspective = computed(() => ({
    ai: s.ai,
    linkedSide: link.control.side.value,
    flipped: windows ? s.flipped : s.own === 'black',
  }))
  const mySide = computed(() => ownSideFor(perspective.value))
  const lab = useLab({
    s,
    prefs,
    e,
    engine,
    variant,
    pos,
    link,
    model,
    result,
    notify,
    safe,
    quiesce,
    runSearch,
  })
  const sources = useSources({
    s,
    prefs,
    pos,
    mySide,
    link,
    result,
    notify,
    trace,
  })
  const myScore = (score) => scoreFor(score?.cp, mySide.value)
  const scoreText = (score) => labelScore(score?.cp, score?.mate, mySide.value)
  const scoreTone = (score) =>
    myScore(score) > 0 ? 'good' : myScore(score) < 0 ? 'danger' : ''
  const opponentTurn = computed(() =>
    isOpponentTurn({ ...perspective.value, turn: pos.value.turn }),
  )
  const skippedOpponent = computed(
    () =>
      opponentTurn.value &&
      (windows || link.control.armed.value
        ? !prefs.analyzeOpponent
        : prefs.myOnly) &&
      prefs.auto &&
      !e.pv.length &&
      !e.best,
  )
  watch(
    () => link.control.armed.value,
    (on, was) => {
      if (on || !was || disposed || windows) return
      engine.clearHand()
      // 手动关闭、权限失效与急停必须撤销已经排队的执行结果。
      if (branch || ['move', 'forecast'].includes(e.role)) {
        stopSearch()
        if (link.ui.mode === 'live' && prefs.auto && shouldAuto()) runSearch()
      }
    },
  )
  watch(
    () => [link.control.receipt.value, link.control.sending.value],
    ([val, sending]) => {
      if (
        !val &&
        !sending &&
        s.queuedEngine &&
        !link.control.posting() &&
        !link.control.expectedMove()
      ) {
        const next = s.queuedEngine
        s.queuedEngine = ''
        changeEngine(next)
      }
    },
  )
  watch(() => [prefs.background, s.lowPowerHold], backgroundChanged)
  function thermal(state) {
    if (!['normal', 'fair', 'serious', 'critical'].includes(state)) return
    s.thermal = state
    s.lowPowerHold = !!prefs.energy && ['serious', 'critical'].includes(state)
    if (s.lowPowerHold) link.event('系统过热，已暂停后台思考')
  }
  watch(
    () => prefs.energy,
    () => thermal(s.thermal),
  )
  watch(
    () => current.value,
    (node) => {
      if (
        windows ||
        !node?.move ||
        prefs.announce === 'off' ||
        s.training ||
        s.review
      )
        return
      const who = opp(pos.value.turn)
      if (
        (prefs.announce === 'mine' && who !== mySide.value) ||
        (prefs.announce === 'other' && who === mySide.value)
      )
        return
      // 播报用合法着法重新生成的中文，忽略导入棋谱中的任意长注解。
      const parent = stateOf(s.doc, node.parent)
      if (!legal(parent, ...parseMove(node.move))) return
      const label = notation(parent, node.move, node.reveal)
      native('readMove', {
        text: team(who) + '，' + label + (check.value ? '，将军' : ''),
      }).catch(() => {})
    },
  )
  function hotkey(e) {
    if (
      s.editing &&
      e.metaKey &&
      e.key.toLowerCase() === 'z' &&
      !e.target.closest?.('input,textarea,select,[contenteditable]')
    ) {
      e.preventDefault()
      editorAction(e.shiftKey ? 'redo' : 'undo')
      return
    }
    if (
      windows &&
      e.ctrlKey &&
      !e.altKey &&
      !e.repeat &&
      !s.modal &&
      !s.pending &&
      !e.target.closest?.('input,textarea,select,[contenteditable]')
    ) {
      const key = e.key.toLowerCase()
      const actions = {
        n: menu[0],
        u: menu[1],
        s: menu[2],
        e: edit,
        f: menu[4],
        k: toggleSearch,
        ',': menu[6],
        l: () => link.action('pick'),
        o: () => link.action('photo'),
        i: () => link.action('clip'),
        '.': link.stop,
      }
      const fn = e.shiftKey ? key === 'm' && compact : actions[key]
      if (
        fn &&
        (!s.compact || [compact, link.stop, menu[4], toggleSearch].includes(fn))
      ) {
        e.preventDefault()
        fn()
        return
      }
    }
    if (e.key === 'Escape') {
      if (s.pending) s.pending = null
      else if (s.modal) closeDialog()
      else if (s.preview) hidePreview()
      else if (s.editing) finishEdit(false)
      else if (s.training) leavePractice()
      else {
        s.selected = -1
        s.showTools = false
      }
      return
    }
    if (s.compact || (!windows && !prefs.keyboard)) return
    if (
      e.target.closest?.('input,textarea,select,[contenteditable]') ||
      s.modal ||
      s.pending ||
      s.editing ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return
    const keys = {
      ArrowLeft: () => (s.preview ? study.previewStep(-1) : step(-1)),
      ArrowRight: () => (s.preview ? study.previewStep(1) : step(1)),
      Home: () => step(-Infinity),
      End: () => step(Infinity),
      ' ': toggleSearch,
      f: () => (s.flipped = !s.flipped),
      u: undo,
    }
    if (
      keys[e.key] &&
      !e.repeat &&
      !(e.key === ' ' && e.target.tagName === 'BUTTON')
    ) {
      e.preventDefault()
      keys[e.key]()
    }
  }
  async function compact() {
    if (
      s.modal ||
      s.pending ||
      s.training ||
      s.review ||
      s.editing ||
      s.ai !== 'off' ||
      s.preview ||
      s.autoReplay
    )
      return
    if (link.control.posting()) return notify('已在投递本手，请稍后切换布局')
    link.control.hold('布局切换中，正在核对原窗口')
    await safe(async () => {
      await native('compact', { value: !s.compact })
      s.compact = !s.compact
      if (!s.compact && link.ui.mode) s.tab = 'link'
    })
  }
  const menu = [
    () => openDialog('new'),
    () => openDialog('import'),
    () => openDialog('save'),
    edit,
    () => (s.flipped = !s.flipped),
    toggleSearch,
    () => openDialog('settings'),
    compact,
    () => openDialog('library'),
    () => openDialog('book'),
    study.exportDiagram,
    () => {
      if (!link.ui.mode) openDialog('ai')
    },
    undo,
    copyFen,
    () => openDialog('fen'),
    switchTurn,
    replay,
    forceNow,
    () => openDialog('settings', 'time'),
    analysePiece,
    excludeTop,
    review,
    study.saveExercise,
    () => openDialog('log'),
    ...['analysis', 'follow', 'review', 'learn'].map(
      (name) => () => window.onDeskLayout?.(name),
    ),
    () => window.onDeskLayout?.('reset'),
    () => openDialog('settings', 'display'),
    () => openDialog('help'),
    () => openDialog('classic'),
    link.pause,
    () => link.ui.mode && link.crop(),
    () => window.onDeskLayout?.('follow'),
    () => openDialog('book', 'cloud'),
    lab.open,
    lab.compare,
  ]
  function switchTurn() {
    if (
      link.ui.mode ||
      s.editing ||
      s.pending ||
      s.review ||
      s.training ||
      s.preview ||
      s.ai !== 'off' ||
      s.autoReplay ||
      s.playClock.active
    )
      return
    const p = { ...pos.value, turn: opp(pos.value.turn) }
    const err = validate(p)
    if (err) return notify(err, true)
    append(s.doc, {
      fen: toFen(p),
      label: '校正为' + team(p.turn) + '行棋',
      source: 'edit',
    })
    localReady = true
    refresh()
  }
  function legacy() {
    if (windows) return
    persist()
    engine.close()
    link.stop()
    sessionStorage.setItem('jq-classic', '1')
    location.reload()
  }
  function flush() {
    if (!s.training) persist()
  }
  onMounted(() => {
    window.onStudioEngine = engine.receive
    if (!windows) {
      window.onThermal = thermal
      native('thermal')
        .then(thermal)
        .catch(() => {})
    }
    window.onStudyAction = (index) => {
      if (
        s.modal ||
        s.pending ||
        (s.compact && ![4, 5, 7, 17, 32].includes(index))
      )
        return
      if (
        !windows &&
        typeof document !== 'undefined' &&
        document.activeElement?.closest?.(
          'input,textarea,select,[contenteditable]',
        ) &&
        ![2, 6, 23, 30].includes(index)
      )
        return
      if ((s.training || s.editing) && ![4, 10, 13, 30].includes(index)) return
      if (s.review && ![4, 10, 13, 21, 23, 30].includes(index)) return
      menu[index]?.()
    }
    window.addEventListener('keydown', hotkey)
    window.addEventListener('pagehide', flush)
    clockBase = performance.now()
    clockTimer = setInterval(tick, 250)
    link.syncReader()
    refreshAnalysisCount()
    // 启动时只恢复棋盘，不对初始阵型或上次保留的局面发起搜索。
    engine.standby(variant.value)
  })
  onUnmounted(() => {
    disposed = true
    stopReview()
    clearTimeout(toastTimer)
    clearTimeout(saveTimer)
    clearInterval(clockTimer)
    clearTimeout(aiTimer)
    stopReplay()
    engine.close()
    flush()
    window.removeEventListener('keydown', hotkey)
    window.removeEventListener('pagehide', flush)
    delete window.onThermal
    delete window.onStudioEngine
    delete window.onStudyAction
  })
  return {
    s,
    prefs,
    ...study,
    inspectSquare,
    meterScore,
    lab,
    sources,
    commitBanks,
    undoBank,
    editIssues,
    editorAction,
    bookmark,
    viewEvaluation,
    darkCorrection,
    applyCorrection,
    switchTurn,
    trace,
    journal,
    exportJournal,
    handPlan,
    forceNow,
    emergency,
    excludeTop,
    retryArchive,
    retimeReplay,
    pos,
    activePos,
    current,
    line,
    book,
    targets,
    check,
    result,
    variant,
    link,
    e,
    engine,
    evalOf,
    mySide,
    myScore,
    scoreText,
    scoreTone,
    opponentTurn,
    skippedOpponent,
    report,
    notify,
    safe,
    analysePiece,
    changeMode,
    create,
    handleSquare,
    move,
    acceptFlip,
    reviewCapture,
    confirmCaptureReview,
    step,
    jump,
    replay,
    undo,
    edit,
    editCell,
    resetEditor,
    finishEdit,
    poolChange,
    openPool,
    confirmPool,
    toggleSearch,
    refresh,
    runSearch,
    startAi,
    pauseClock,
    pushArrow,
    review,
    practice,
    leavePractice,
    showVariation,
    hidePreview,
    keepVariation,
    openDialog,
    closeDialog,
    ...files,
    archive,
    loadGame,
    libraryAction,
    copyFen,
    model,
    changeEngine,
    applySettings,
    changeBranch,
    bookAction,
    clearAnalysisCache,
    legacy,
    compact,
    exercise,
  }
}
