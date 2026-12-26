import {
  reactive,
  shallowRef,
  toRef,
  computed,
  watch,
  onMounted,
  onUnmounted,
} from 'vue'
import { native, windows } from '../native'
import { decode } from '../vision.js'
import { timePlan } from './thinking.js'
import { clampInteger } from './hardware.js'
import { useSeries } from './useSeries.js'
import { useWindowPlay } from '../useWindowPlay.js'
import {
  toFen,
  pack,
  validate,
  moves,
  team,
  modeTitle,
  initial,
  names,
} from './position.js'
import { documentFor, recordMoves, append, prune } from './notation.js'
import {
  parseTray,
  reconcilePool,
  TrayConsensus,
  removedInHistory,
} from './inventory.js'
import { CaptureTray } from './captureTray.js'
import { Follower, observed } from './continuity.js'
import { loadValue, saveValue } from './library.js'

export function useLink({
  result: gameResult,
  trace,
  beforeFollow,
  afterFollow,
  ensureDecision,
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
}) {
  const ui = reactive({
    mode: '',
    route: windows ? 'mouse' : 'window',
    device: '',
    session: null,
    paused: false,
    label: '',
    poolMessage: '',
    poolUpdates: 0,
    known: false,
    estimated: false,
    locked: false,
    message: '',
    phase: 'off',
    detail: '',
    cost: 0,
    count: 0,
    repairs: 0,
    bridged: 0,
    stable: 0,
    seen: 0,
    windowId: 0,
    geometry: 0,
    age: 0,
    duplicates: 0,
    weakCells: [],
    pending: null,
    unclear: 0,
    method: '',
    lastMove: '',
    samples: { enabled: true, count: 0, used: 0 },
    lastSample: null,
    events: [],
    crop: '',
    region: null,
    profiles: loadValue('profiles', []),
    currentProfile: '',
    profileClock: null,
    bindClock: false,
    lastGrid: null,
    latestSeq: 0,
    blockedSeq: null,
    preferredTurn: '',
    manual: false,
    orientation: 'auto',
  })
  const tray = new TrayConsensus()
  const follower = new Follower()
  const state = shallowRef(null),
    e = engine.ui
  const turn = computed(() => (ui.known ? pos.value.turn : ''))
  const game = {
    sideToMove: computed(() => pos.value.turn),
    validationStatus: computed(() => validate(pos.value) || '正常'),
    generateFen: () => toFen(pos.value),
    getAllLegalMovesForCurrentPosition: () => moves(pos.value),
  }
  const run = computed(
    () =>
      e.phase === 'ready' || e.phase === 'thinking' || e.phase === 'stopping',
  )
  const engineView = {
    isEngineLoaded: run,
    bestMove: computed(() => e.delivery?.move || ''),
    ticket: toRef(e, 'delivery'),
    invalidate: engine.renew,
    claim(item) {
      if (
        e.task !== item.task ||
        e.role !== 'read' ||
        e.fen !== item.fen ||
        e.best !== item.move ||
        e.phase !== 'ready'
      )
        return false
      e.delivery = { ...item, earliest: performance.now() }
      return true
    },
    analysisBaseFen: toRef(e, 'fen'),
    isThinking: computed(() => e.phase === 'thinking'),
    isStopping: computed(() => e.phase === 'stopping'),
    isPondering: computed(() => ['forecast', 'scout'].includes(e.role)),
  }
  let series
  const actionable = computed(
    () =>
      ui.locked &&
      ui.known &&
      !ui.estimated &&
      !gameResult.value &&
      ui.mode === 'live' &&
      !ui.paused &&
      !ui.manual &&
      ui.phase === 'locked' &&
      !ui.pending &&
      !series?.state.checkingButton &&
      !series?.state.triggered &&
      !s.modal,
  )
  const control = useWindowPlay({
    native,
    record: event,
    trace,
    identity: () => [ui.session, s.doc.id, s.doc.cursor].join('/'),
    revalidate: (picture, fresh) => {
      if (!prefs.autoPool || variant.value !== 'jieqi' || !picture?.tray)
        return true
      const facts = parseTray(picture.tray, fresh.flipped)
      const correction = reconcilePool(
        pos.value,
        facts,
        removedInHistory(s.doc),
      )
      if (correction.changed) native('retry').catch(() => {})
      return !correction.changed
    },
    game,
    engine: engineView,
    mode: toRef(ui, 'mode'),
    turn,
    state,
    paused: toRef(ui, 'paused'),
    auto: toRef(prefs, 'auto'),
    warn: computed(() => !actionable.value),
    preview: toRef(ui, 'crop'),
    analyse: ensureDecision,
    sameFrame: () =>
      actionable.value && state.value?.board === pack(pos.value.cells),
    gap: () => prefs.gap,
    stable: actionable,
    resilient: true,
    macRecovery: !windows,
    allowLanding: () =>
      ui.mode === 'live' &&
      ui.known &&
      !ui.estimated &&
      !s.modal &&
      !ui.paused &&
      !ui.crop &&
      !ui.pending &&
      !gameResult.value &&
      !['covered', 'lost', 'paused'].includes(ui.phase),
    checkingButton: () =>
      !!(series?.state.checkingButton || series?.state.triggered),
    route: () => ui.route,
    device: () => ui.device,
  })
  series = useSeries({
    s,
    ui,
    control,
    native,
    variant,
    gameResult,
    stopSearch,
    notify,
    event,
    pauseForDialog,
    resumeDialog,
  })
  watch(gameResult, (outcome) => {
    if (outcome && ui.mode === 'live' && ui.locked)
      control.hold('本局已结束，自动走棋等待新局', true)
  })
  let recheck = 0,
    round = 0,
    waitStart = 0,
    startingBoard = '',
    lastSaved = '',
    dialogWasPaused = false,
    keepControl = false,
    dialogSession = null
  function event(msg) {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    if (ui.events[0]?.msg !== msg) ui.events.unshift({ time, msg })
    ui.events = ui.events.slice(0, 20)
  }
  function clearWait() {
    clearTimeout(recheck)
    recheck = 0
    round = 0
    waitStart = 0
  }
  function locked(vision, soft) {
    ui.locked = true
    ui.pending = null
    ui.unclear = 0
    ui.phase = soft || vision.manualReview ? 'soft' : 'locked'
    ui.stable = performance.now()
    ui.count = vision.count
    ui.message = !ui.known
      ? '请确认行棋方，或等待下一步'
      : soft
        ? '盘面已同步，复核中'
        : '跟随中'
    if (ui.estimated)
      ui.message = '已接入新局 · 暂按' + team(pos.value.turn) + '先走'
    if (ui.mode === 'image' && !ui.estimated)
      ui.message = soft ? '已识别，请核对图中棋子' : '图片已识别'
    ui.manual = !!vision.manualReview || soft
    ui.detail = vision.review || ''
    clearWait()
  }
  function sample(frame, v, reason, details) {
    if (!frame.sampleID || ui.mode !== 'live' || ui.paused || ui.crop) return
    const board = v?.board || '',
      previous = state.value?.board || ''
    const signature = board || previous + '-' + (details[0] || reason)
    ui.lastSample = {
      id: frame.sampleID,
      board,
      previous,
      signature,
      details,
      reason,
    }
    if (
      ui.samples.enabled &&
      !ui.samples.full &&
      lastSaved !== reason + signature
    ) {
      native('sample', ui.lastSample)
        .then((ok) => {
          if (ok) lastSaved = reason + signature
        })
        .catch(() => {})
    }
  }
  function pending(message, frame, v = null, kind = 'wait') {
    const now = performance.now()
    if (!waitStart) waitStart = now
    const delay = now - waitStart
    ui.phase = kind === 'covered' ? 'covered' : 'settling'
    ui.unclear++
    ui.detail = message
    if (kind === 'covered') {
      // 临时盖住网格并不能证明对局已结束，原盘恢复清晰后也应能继续走。
      control.hold('画面遮挡中，恢复后自动核对棋盘')
      if (!control.armed.value || ['scout', 'forecast'].includes(e.role))
        stopSearch(false)
      clearWait()
      ui.message = '结算中，等待下一局'
      return
    }
    if (delay < 700 && ui.mode === 'live') {
      ui.message = state.value ? '同步中' : '正在定位棋盘'
    } else {
      ui.message = state.value ? '保留上个局面 · 自动复核中' : '正在复核棋盘'
      if (delay > 2200 && control.armed.value)
        control.hold('暂缓点击，棋盘稳定后继续')
    }
    if (kind === 'unresolved' && v && !v.uncertain) {
      ui.pending = v
      ui.message = '当前画面与棋谱不连续'
      ui.detail = '正在重新校对。若已切换对局，可从当前盘面重新接入。'
    } else ui.pending = null
    if (ui.mode === 'image') {
      ui.message = message
      return
    }
    // 与画面刷新分开计时，静止也可重新取帧。长时间遮挡只低频检查，用户停止或换窗立即撤销。
    if (!windows && control.expectedMove()) {
      // 本手回读已拥有独立的有限取帧计划，识别器和巡检器不再叠加主动刷新。
      if (control.waitingForChange.value) ui.message = '保留局面，等待实际走子'
      return
    }
    if (round >= 5 && !ui.pending) {
      ui.message = state.value
        ? gameResult.value
          ? '正在检测下一关'
          : '已保留局面，画面变化后继续'
        : '请放大或框选完整棋盘'
      return
    }
    if (!recheck && round < 5) {
      const session = ui.session
      recheck = setTimeout(
        () => {
          recheck = 0
          if (
            ui.mode !== 'live' ||
            ui.paused ||
            session !== ui.session ||
            ui.crop
          )
            return
          round++
          // 结算弹窗或换关动画会遮住网格，不能因此丢掉与游戏绑定的续盘方案。
          if (
            round >= 3 &&
            ui.region &&
            ui.currentProfile &&
            !v &&
            !control.armed.value &&
            !control.arming.value &&
            !series.state.armed &&
            !series.state.plan &&
            !gameResult.value
          ) {
            ui.region = null
            ui.currentProfile = ''
            event('已保存的棋盘位置不匹配，自动重新定位')
            native('region', { rect: [] }).catch(() => {})
          } else native('retry').catch(() => {})
        },
        [control.armed.value ? 100 : 250, 450, 900, 1400, 2300][round],
      )
    }
  }
  function syncPool(v, outcome) {
    if (outcome.kind === 'start') {
      ui.poolUpdates = 0
      ui.poolMessage = ''
    }
    if (!prefs.autoPool || outcome.soft || v.manualReview || v.uncertain) return
    const p = follower.current?.p
    if (!p || p.variant !== 'jieqi' || p.cells.join('') !== v.cells.join(''))
      return
    if (
      outcome.kind === 'same' &&
      (control.expectedMove() || control.posting())
    )
      return
    if (
      !['start', 'same', 'move', 'rejoin', 'finishSlide', 'repair'].includes(
        outcome.kind,
      )
    )
      return
    const old = outcome.kind === 'start' ? {} : removedInHistory(s.doc)
    const fixed = reconcilePool(p, v.trayFacts, old)
    if (!fixed.changed) return
    const note =
      fixed.changes.map((row) => row.text).join('、') || '已对齐可见的暗吃身份'
    ui.poolMessage = '自动校正 · ' + note
    ui.poolUpdates++
    trace('暗池校正', { count: fixed.changes.length })
    event(ui.poolMessage)
    // 跟随器、实盘节点与引擎 FEN 必须同时更新。补充暗吃证据只改变本手记录，不制造额外走子。
    Object.assign(p, { pool: fixed.p.pool, captured: fixed.p.captured })
    if (outcome.kind === 'start') {
      outcome.p = p
      if (outcome.openingStep) outcome.openingStep.after = p
    }
    if (outcome.steps?.length) {
      outcome.position = p
      const last = outcome.steps.at(-1)
      if (last.after) last.after = p
    }
    if (outcome.kind === 'same') {
      const node = s.doc.nodes[s.doc.cursor]
      if (node.fen === toFen(p)) return
      node.fen = toFen(p)
      delete node.score
      node.inventory = note
      s.doc.date = Date.now()
      control.hold('暗子池已更新，正在重新核对')
      stopSearch()
      outcome.inventory = true
    }
  }
  function applyVision(v, outcome) {
    syncPool(v, outcome)
    const prior = state.value,
      soft = outcome.soft
    if (outcome.kind === 'start') {
      startingBoard = v.board
      if (prior) archive()
      if (prior || series.state.triggered) series.nextBoard()
      // 换局清空棋谱与旧落子授权，但保留本次连线中用户打开的两个开关。
      if (prior && variant.value === outcome.p.variant && !outcome.softRejoin)
        control.beginRound(outcome.estimated || !outcome.known)
      else control.off()
      state.value = v
      ui.estimated = !!outcome.estimated
      ui.known = outcome.known || ui.estimated
      if (prior || outcome.puzzle) {
        ui.bridged = 0
        ui.repairs = 0
        ui.lastMove = ''
        ui.lastSample = null
        lastSaved = ''
        event(
          outcome.puzzle
            ? '已识别新残局，开始独立棋谱'
            : '已识别下一局，开始独立棋谱',
        )
      }
      ui.preferredTurn = ''
      const p = outcome.p
      const title =
        (ui.label || modeTitle(p.variant)) +
        ' · ' +
        new Date().toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      const doc = documentFor(
        outcome.openingStep ? initial(p.variant) : p,
        title,
      )
      if (outcome.openingStep) recordMoves(doc, [outcome.openingStep], 'link')
      const switchReader = variant.value !== p.variant
      newDocument(
        doc,
        ui.orientation === 'auto' ? v.flipped : ui.orientation === 'black',
        false,
      )
      if (switchReader) syncReader()
      locked(v, soft)
      event(
        '已同步 ' +
          v.count +
          ' 枚棋子，' +
          (v.flipped ? '黑方在下' : '红方在下'),
      )
      refresh()
    } else if (outcome.kind === 'move') {
      const { steps, position, first } = outcome
      if (!ui.known || ui.estimated) {
        ui.estimated = false
        if (first !== pos.value.turn) delete s.doc.nodes[s.doc.cursor].score
        s.doc.nodes[s.doc.cursor].fen = toFen({ ...pos.value, turn: first })
        ui.known = true
      }
      const proof = beforeFollow()
      control.changed(steps, prior, v)
      if (steps.length > 1) ui.bridged += steps.length - 1
      recordMoves(s.doc, steps, 'link')
      state.value = v
      if (v.flipped !== prior.flipped && ui.orientation === 'auto')
        s.flipped = v.flipped
      locked(v, soft)
      ui.lastMove = s.doc.nodes[s.doc.cursor].label
      const label =
        steps.length > 1 ? '已补齐 ' + steps.length + ' 步' : '已同步'
      event(label + ' · ' + steps.map((x) => x.uci).join(' → '))
      if (steps.length > 1) ui.message = label
      trace('同步', { steps: steps.length })
      afterFollow(proof, steps, soft || v.manualReview)
    } else if (outcome.kind === 'rejoin') {
      control.hold('断流后已接回，正在复核棋盘', false, true)
      append(s.doc, {
        label: '断流后接回',
        fen: toFen(outcome.before),
        source: 'gap',
        comment: '这一段缺少完整画面，未推测丢失的着法。',
      })
      recordMoves(s.doc, outcome.steps, 'link')
      state.value = v
      ui.estimated = false
      ui.known = true
      ui.repairs++
      locked(v, true)
      event('后续合法着法已验证，保留缺步标记并恢复分析')
      refresh()
    } else if (outcome.kind === 'finishSlide') {
      control.hold('落点已校正，正在复核棋盘', false, true)
      const n = s.doc.nodes[s.doc.cursor]
      if (n.parent >= 0 && n.source === 'link' && !n.children.length) {
        prune(s.doc, s.doc.cursor)
        recordMoves(s.doc, outcome.steps, 'link')
      } else
        append(s.doc, {
          fen: toFen(outcome.position),
          label: '落点校正',
          source: 'repair',
        })
      state.value = v
      ui.repairs++
      locked(v, true)
      event('已校正滑动中的落点')
      refresh()
    } else if (outcome.kind === 'repair') {
      // 棋子身份纠正并不能证明已经走子，保留尚未回读的落子请求。
      control.hold('局面已修正，正在复核棋盘')
      state.value = v
      append(s.doc, {
        label: outcome.message,
        source: 'repair',
        fen: toFen(outcome.position),
      })
      locked(v, true)
      ui.repairs++
      event('根据多帧证据' + outcome.message)
      refresh()
    } else if (outcome.kind === 'orientation') {
      control.off('棋盘方向改变')
      state.value = v
      if (ui.orientation === 'auto') s.flipped = v.flipped
      locked(v, soft)
      event('棋盘方向已更新')
    } else if (outcome.kind === 'same') {
      const resume = ui.phase !== 'locked' || outcome.inventory
      if (!soft && (state.value?.uncertain || state.value?.manualReview))
        state.value = v
      locked(v, soft)
      // 原局面复原不清空评分或不断打断搜索。
      if (
        resume &&
        ui.phase === 'locked' &&
        ui.known &&
        !e.best &&
        ['off', 'ready'].includes(e.phase) &&
        !e.pv.length
      )
        runSearch()
    }
  }
  const captureTray = new CaptureTray()
  // Mac 保留双侧吃子明细。Windows 的识别器直接给出下方 16 个字形计数。
  function captureCounts(frame) {
    if (!prefs.autoPool) return null
    return frame.trayCounts ?? (Array.isArray(frame.tray) ? frame.tray : null)
  }
  function onFrame(frame) {
    if (
      !ui.mode ||
      ui.paused ||
      ui.crop ||
      (frame.session != null && frame.session !== ui.session)
    )
      return
    // 发生断流后，旧缓存的超时重算不能解除失联状态，必须等到新的物理采样序号。
    if (
      ui.blockedSeq !== null &&
      frame.sequence != null &&
      frame.sequence <= ui.blockedSeq
    )
      return
    // 同一采集序号的缓存重放不能自证稳定，也不能解除一次断流。单张图片仍按只读路径处理。
    if (
      !windows &&
      ui.mode === 'live' &&
      frame.sequence != null &&
      ui.latestSeq &&
      frame.sequence <= ui.latestSeq
    ) {
      ui.duplicates++
      return
    }
    const signalRestored = ui.blockedSeq !== null || ui.phase === 'lost'
    const geometryChanged =
      frame.geometry != null && ui.geometry !== frame.geometry
    ui.windowId = frame.window || 0
    ui.geometry = frame.geometry || 0
    ui.age = Math.max(0, +frame.age || 0)
    if (
      !windows &&
      frame.cached &&
      ui.mode === 'live' &&
      (!ui.locked || ui.phase !== 'locked' || ui.blockedSeq !== null)
    ) {
      ui.duplicates++
      if (!recheck) pending('等待独立新帧', frame)
      return
    }
    ui.latestSeq = frame.sequence || 0
    ui.blockedSeq = null
    // 选中棋子可能使这一帧处于抬起状态。允许重新发起独立的选中核验，
    // 此处不把候选画面当作可直接落子的稳定局面。
    if (signalRestored && control.expectedMove() && !frame.cached)
      control.wake('ready')
    ui.seen++
    if (!frame.cached) ui.cost = frame.cost || 0
    if (frame.grid && frame.source) {
      const [x, y, w, h] = frame.grid,
        [ox, oy, sw, sh] = frame.source
      ui.lastGrid = [(x + ox) / sw, (y + oy) / sh, w / sw, h / sh]
    }
    let v
    try {
      v = decode(frame)
    } catch (err) {
      const m = err.message || '等待下一帧'
      follower.miss(m, performance.now(), frame.covered)
      sample(frame, null, '动画或遮挡', [m])
      pending(m, frame, null, frame.covered ? 'covered' : 'wait')
      return
    }
    const code = {
      K: '帅',
      k: '将',
      R: '车',
      r: '车',
      C: '炮',
      c: '炮',
      P: '兵',
      p: '卒',
      A: '仕',
      a: '士',
      B: '相',
      b: '象',
      N: '马',
      n: '马',
      X: '暗',
      x: '暗',
      '.': '空',
    }
    ui.weakCells = (v.flags || [])
      .filter((f) => Number.isInteger(f.row) && Number.isInteger(f.col))
      .map((f) => {
        const x = f.detected || f.first,
          y = f.selected || f.second
        const ix = f.row * 9 + f.col,
          j = v.flipped ? 89 - ix : ix
        return {
          cell: String.fromCharCode(97 + (j % 9)) + (9 - Math.floor(j / 9)),
          kind: f.kind || '待核对',
          first: code[x] || '',
          other: code[y] || '',
        }
      })
      .slice(0, 12)
    ui.method = v.layout ? '整盘分类' : v.jj ? '木纹逐格' : '通用检测'
    if (prefs.autoPool)
      v.trayFacts = tray.observe(frame, v, ui.mode === 'image')
    const result = follower.observe(v, {
      variant: variant.value,
      sequence: frame.sequence,
      requireNew: !windows && ui.mode === 'live',
      photo: ui.mode === 'image',
      preferredTurn: ui.preferredTurn,
      expected: control.expectedForFollow(),
      finished: !!gameResult.value || series.state.triggered,
      restartBoard:
        series.state.triggered &&
        series.state.awaiting &&
        frame.seriesClear &&
        !frame.cached
          ? startingBoard
          : '',
      nextSide: v.flipped ? 'black' : 'red',
      presetSide: series.configuredSide(v.flipped ? 'black' : 'red'),
    })
    const reason =
      result.kind === 'move' && result.steps.length > 1
        ? '连续走子'
        : v.flags?.length
          ? '模型冲突或补检'
          : v.uncertain
            ? '待核对'
            : result.kind === 'unresolved'
              ? '多格变化'
              : '稳定局面'
    if (result.kind !== 'wait' || v.uncertain || v.flags?.length)
      sample(frame, v, reason, v.flags || [])
    if (['wait', 'unresolved', 'covered'].includes(result.kind)) {
      if (
        ui.mode === 'live' &&
        result.kind === 'wait' &&
        !frame.cached &&
        !v.uncertain
      )
        captureTray.preview(captureCounts(frame))
      pending(result.message, frame, v, result.kind)
      return
    }
    const before = s.doc.cursor
    applyVision(v, result)
    if (!prefs.autoPool) captureTray.reset()
    else if (ui.mode === 'live' && variant.value === 'jieqi') {
      // 起点已发出时不得用迟到的栏位更新替换本手 FEN。跟随器仍可接收真实的下一手。
      const defer =
        result.kind === 'same' && (control.posting() || control.expectedMove())
      const piece = captureTray.observe(
        s.doc,
        before,
        result.kind,
        pos.value.cells,
        v.flipped,
        defer || frame.cached || v.uncertain || v.lifted || v.manualReview
          ? null
          : captureCounts(frame),
      )
      if (piece) {
        // 重放棋谱可能已经扣过对应暗子。按库存上限交叉校验，不能再扣一次同一条证据。
        const fixed = reconcilePool(
          pos.value,
          v.trayFacts,
          removedInHistory(s.doc),
        )
        if (fixed.changed) {
          const node = s.doc.nodes[s.doc.cursor]
          node.fen = toFen(fixed.p)
          delete node.score
        }
        reanchor(pos.value)
        persist()
        event('已识别吃暗 · ' + names[piece])
        if (!control.expectedMove()) refresh()
      }
    }
    if (!windows && !frame.cached && ui.mode === 'live' && actionable.value) {
      control.wake(geometryChanged || signalRestored ? 'ready' : 'frame')
    }
  }
  function resetState() {
    if (s.modal === 'series') {
      s.modal = ''
      series.state.draft = null
      series.state.shot = null
    }
    clearWait()
    follower.reset()
    tray.reset()
    captureTray.reset()
    ui.poolMessage = ''
    ui.poolUpdates = 0
    startingBoard = ''
    state.value = null
    ui.pending = null
    ui.estimated = false
    ui.known = false
    ui.locked = false
    ui.manual = true
    ui.windowId = ui.geometry = ui.duplicates = ui.age = 0
    ui.weakCells = []
    ui.latestSeq = 0
    ui.blockedSeq = null
    ui.lastSample = null
    ui.detail = ''
    ui.preferredTurn = ''
    ui.lastGrid = null
    ui.crop = ''
    ui.count = 0
    ui.method = ''
    lastSaved = ''
  }
  function onStatus(info) {
    if (info.state === 'warning') {
      if (!ui.mode) {
        notify(info.message, true)
        return
      }
      control.hold('正在等待原窗口恢复')
      clearWait()
      ui.phase = 'lost'
      ui.blockedSeq = ui.latestSeq
      ui.message = info.message
      ui.detail = ''
      event(info.message)
      if (!control.armed.value || ['scout', 'forecast'].includes(e.role))
        stopSearch(false)
      trace('失联')
      return
    }
    if (info.state === 'off' && !ui.mode) {
      ui.session = info.session
      return
    }
    if (ui.mode && state.value) archive()
    if (info.state !== 'off' && !ui.mode) {
      persist()
      archive()
    }
    control.off()
    if (info.state !== 'off' || !s.review?.auto) quiesce()
    resetState()
    ui.profileClock = null
    ui.bindClock = false
    ui.route = windows ? 'mouse' : 'window'
    ui.device = ''
    series.stop()
    ui.mode = info.state === 'off' ? '' : info.state
    ui.session = info.session
    ui.label = info.label || ''
    ui.paused = false
    ui.message = info.message || ''
    ui.region = null
    ui.currentProfile = ''
    ui.phase = ui.mode ? 'searching' : 'off'
    ui.orientation = 'auto'
    if (ui.mode) {
      s.tab = 'link'
      s.modal = ''
      s.showTools = false
      ui.bridged = 0
      ui.repairs = 0
      ui.seen = 0
      ui.events = []
      event('接入' + (ui.label || '图片'))
      const name =
        ui.mode === 'live' &&
        loadValue('profile:' + ui.label + ':' + variant.value, '')
      const preset = name && ui.profiles.find((p) => p.name === name)
      if (preset) useProfile(preset)
    }
  }
  function selectTurn(color) {
    ui.preferredTurn = color
    if (!state.value) return
    if (control.armed.value && control.expectedMove())
      return notify('正在等待上一手回读，请先停止自动走棋再校正')
    if (ui.known && !ui.estimated && pos.value.turn === color) return
    const next = { ...pos.value, turn: color }
    const err = validate(next)
    if (err) return notify(err, true)
    if (pos.value.turn !== color) {
      if (!ui.known && s.doc.cursor === 0 && !s.doc.nodes[0].children.length) {
        s.doc.nodes[0].fen = toFen(next)
        delete s.doc.nodes[0].score
      } else
        append(s.doc, { fen: toFen(next), label: '校正轮次', source: 'edit' })
    }
    if (control.armed.value) control.confirmTurn()
    else control.off()
    ui.estimated = false
    ui.known = true
    follower.anchor(next, state.value, true)
    ui.message = '已选' + team(color) + '走棋'
    event(ui.message)
    refresh()
  }
  function replacePosition(p) {
    if (state.value) follower.anchor(p, state.value, ui.known)
    control.off()
  }
  function reanchor(p) {
    if (state.value) follower.anchor(p, state.value, ui.known && !ui.estimated)
  }
  function accept() {
    const v = ui.pending
    if (!v || v.uncertain || v.lifted) return
    safe(async () => {
      const next = observed(v, variant.value)
      follower.anchor(next.p, v, next.known)
      applyVision(v, { kind: 'start', ...next, soft: true, softRejoin: true })
      ui.preferredTurn = ''
      event('已重新接入画面，原棋谱已保留')
    })
  }

  function reader() {
    return (
      {
        auto: variant.value === 'xiangqi' ? 3 : 0,
        wood: 2,
        general: 1,
        board: 3,
      }[prefs.reader] ?? 0
    )
  }
  function syncReader() {
    return safe(() => native('reader', { skin: reader(), hz: +prefs.hz || 12 }))
  }
  function action(op) {
    s.showTools = false
    return safe(async () => {
      if (['pick', 'photo', 'clip'].includes(op)) {
        if (s.editing || s.pending || s.review || s.training)
          return notify('请先完成编辑、翻子或复盘')
        control.off()
        await syncReader()
      }
      if (windows && op === 'pick') {
        ui.choices = await native('pick')
        if (!ui.choices.length) notify('没有可选窗口，请先打开游戏或投屏')
        return
      }
      await native(op)
    })
  }
  function stop() {
    if (!ui.mode) return
    control.off()
    onStatus({ state: 'off', session: ui.session })
    native('end').catch(() => {})
  }
  async function pause() {
    if (ui.mode !== 'live') return
    clearWait()
    control.off()
    ui.paused = !ui.paused
    ui.phase = ui.paused ? 'paused' : 'searching'
    ui.message = ui.paused ? '已暂停跟随 · 自动操作已关闭' : '正在重新同步'
    if (ui.paused) stopSearch(false)
    await safe(() => native('pause', { value: ui.paused }))
  }
  function pauseForDialog(type = '') {
    dialogWasPaused = ui.paused
    dialogSession = ui.session
    clearWait()
    keepControl =
      !windows &&
      type === 'series' &&
      control.armed.value &&
      !control.posting() &&
      !control.expectedMove()
    if (keepControl) {
      control.hold('录制续盘按钮中，返回后重新核对原窗口')
      if (['forecast', 'scout'].includes(e.role)) stopSearch()
    } else control.off()
    ui.paused = true
    return native('pause', {
      value: true,
      temporary: keepControl,
      session: ui.session,
    })
  }
  function resumeDialog() {
    ui.crop = ''
    if (!ui.mode || ui.session !== dialogSession) return
    ui.paused = dialogWasPaused
    ui.phase = ui.paused ? 'paused' : 'searching'
    const temporary = keepControl && control.armed.value
    keepControl = false
    safe(async () => {
      await native('pause', {
        value: ui.paused,
        temporary,
        session: ui.session,
      })
      if (!ui.paused && ui.mode === 'live') await native('retry')
    })
  }
  async function crop() {
    if (control.armed.value || series.state.armed)
      return notify('请先关闭自动走棋与续盘，再更改棋盘范围')
    try {
      await pauseForDialog()
      ui.crop = await native('preview')
      s.modal = 'crop'
    } catch {
      resumeDialog()
      notify('请先让棋盘在窗口中完整显示', true)
    }
  }
  function applyCrop(rect = []) {
    clearWait()
    control.off()
    ui.crop = ''
    s.modal = ''
    ui.paused = false
    ui.pending = null
    ui.region = rect.length ? [...rect] : null
    ui.phase = 'searching'
    ui.message = '正在按新范围复核'
    // 原来的可靠局面仍是锚点。重框选不应平白丢失棋谱、行棋方和剩余子池。
    if (state.value)
      follower.anchor(pos.value, state.value, ui.known && !ui.estimated)
    if (!rect.length) {
      ui.profileClock = null
      ui.bindClock = false
      if (ui.currentProfile)
        saveValue('profile:' + ui.label + ':' + variant.value, '')
      ui.currentProfile = ''
    }
    return safe(() => native('region', { rect }))
  }
  function clearAnchor() {
    series.stop()
    control.off()
    if (state.value) archive()
    resetState()
    ui.paused = false
    ui.phase = 'searching'
    ui.message = '正在从当前局面接入'
    safe(() => native('region', { rect: ui.region || [] }))
  }
  async function switchVariant(type) {
    // 同一个已授权的投屏可以切换游戏。切换棋规时先截断旧帧，保留当前窗口授权。
    if (!ui.mode || type === variant.value) return
    const session = ui.session
    ui.paused = true
    control.off('棋种切换，请重新确认走棋方')
    await safe(() => native('pause', { value: true }))
    if (ui.session !== session || !ui.mode) return
    if (state.value) archive()
    const rect = ui.region
    resetState()
    s.tab = 'link'
    newDocument(documentFor(initial(type)), false, false)
    ui.currentProfile = ''
    ui.profileClock = null
    ui.bindClock = false
    ui.orientation = 'auto'
    ui.message = '正在按' + modeTitle(type) + '重新识别'
    await syncReader()
    if (ui.session === session && ui.mode) await applyCrop(rect || [])
  }
  function selectReader(r) {
    if (series.state.armed) series.stop('识别方式已更改，请重新开启续盘')
    prefs.reader = r
    control.off()
    if (ui.mode) {
      clearWait()
      ui.phase = 'searching'
      ui.message = '正在切换识别方式'
    }
    syncReader()
  }
  function saveProfile(name) {
    const key = name.trim().slice(0, 36)
    if (!key) return notify('请输入方案名')
    const rect = ui.region || ui.lastGrid
    if (!rect) return notify('定位棋盘后才能保存方案')
    if (
      rect.some((n) => !Number.isFinite(n) || n < 0) ||
      rect[0] + rect[2] > 1 ||
      rect[1] + rect[3] > 1
    )
      return notify('请重新对齐棋盘边界')
    const item = {
      name: key,
      reader: prefs.reader,
      hz: prefs.hz,
      variant: variant.value,
      rect: [...rect],
      orientation: ui.orientation,
      clock: ui.bindClock
        ? timePlan(s.roundPlan || ui.profileClock || prefs)
        : null,
    }
    ui.profileClock = item.clock
    ui.profiles = [item, ...ui.profiles.filter((p) => p.name !== key)]
    saveValue('profiles', ui.profiles)
    ui.currentProfile = key
    if (ui.mode === 'live')
      saveValue('profile:' + ui.label + ':' + variant.value, key)
    notify('已保存棋盘范围和识别设置')
  }
  async function useProfile(item) {
    if (!item) return
    if (variant.value !== item.variant)
      return notify('请先选择' + modeTitle(item.variant))
    ui.currentProfile = item.name
    ui.bindClock = !!item.clock
    ui.profileClock = item.clock ? timePlan(item.clock) : null
    ui.orientation = item.orientation || 'auto'
    prefs.reader = item.reader
    prefs.hz = clampInteger(item.hz, 6, 12, prefs.hz)
    if (ui.orientation !== 'auto') s.flipped = ui.orientation === 'black'
    control.off()
    const session = ui.session
    await syncReader()
    if (ui.mode && ui.session === session) {
      if (ui.mode === 'live')
        saveValue('profile:' + ui.label + ':' + variant.value, item.name)
      await applyCrop(item.rect)
    }
  }
  function removeProfile() {
    ui.profileClock = null
    ui.bindClock = false
    ui.profiles = ui.profiles.filter((p) => p.name !== ui.currentProfile)
    saveValue('profiles', ui.profiles)
    ui.currentProfile = ''
    saveValue('profile:' + ui.label + ':' + variant.value, '')
  }
  function samples(enabled) {
    return safe(async () => {
      ui.samples = await native('samples', { enabled })
    })
  }
  function mark() {
    if (!ui.lastSample) return
    safe(async () => {
      const ok = await native('sample', {
        ...JSON.parse(JSON.stringify(ui.lastSample)),
        manual: true,
      })
      notify(ok ? '已在本机保留本帧错例' : '暂时无法保存，请等画面更新', !ok)
    })
  }
  let supervision = 0,
    lastProbe = 0,
    lastContext = '',
    probes = 0
  function supervise() {
    // 普通侦听器负责即时响应。这个低频检查覆盖静止棋盘、后台延迟以及错过一次状态通知的情况。
    if (
      ui.mode !== 'live' ||
      ui.paused ||
      ui.crop ||
      s.modal ||
      control.posting() ||
      series.state.checkingButton
    )
      return
    if (
      !control.armed.value &&
      !series.state.armed &&
      !['settling', 'soft', 'lost', 'covered', 'searching'].includes(ui.phase)
    )
      return
    if (!actionable.value || series.state.triggered) {
      if (!windows && (control.expectedMove() || ui.phase === 'lost')) return
      const context = [
        ui.session,
        ui.geometry,
        series.state.triggered,
        s.doc.id,
        s.doc.cursor,
      ].join('/')
      if (context !== lastContext) {
        probes = 0
        lastContext = context
      }
      const now = performance.now()
      if (
        !recheck &&
        (windows || probes < 2) &&
        now - lastProbe > (control.armed.value ? 1050 : 2500) &&
        (['soft', 'settling', 'covered', 'lost', 'searching'].includes(
          ui.phase,
        ) ||
          series.state.triggered)
      ) {
        lastProbe = now
        probes++
        native('retry').catch(() => {})
      }
      return
    }
    if (!control.armed.value || !prefs.auto || control.expectedMove()) return
    if (e.phase === 'off' || e.phase === 'error') {
      engine.wake(variant.value)
      return
    }
    control.recover()
  }
  onMounted(() => {
    supervision = setInterval(supervise, 900)
    window.onScanBoxes = onFrame
    window.onScanStatus = onStatus
    window.onSampleStatus = (value) => (ui.samples = value)
    window.onStreamLag = (id) => {
      if (id !== ui.session || ui.paused) return
      ui.phase = 'lost'
      ui.blockedSeq = ui.latestSeq
      ui.message = '共享流暂时中断，正在尝试恢复'
      event(ui.message)
      control.hold('共享流暂时中断，正在自动恢复')
      if (!control.armed.value || ['scout', 'forecast'].includes(e.role))
        stopSearch(false)
      trace('断流')
    }
    samples()
  })
  onUnmounted(() => {
    clearInterval(supervision)
    clearWait()
    if (ui.mode) native('end').catch(() => {})
    delete window.onScanBoxes
    delete window.onScanStatus
    delete window.onSampleStatus
    delete window.onStreamLag
  })
  return {
    ui,
    control,
    series,
    state,
    actionable,
    submitOnce: () => {
      if (
        windows ||
        !actionable.value ||
        control.armed.value ||
        control.arming.value ||
        series.state.armed ||
        e.role !== 'read' ||
        e.phase !== 'ready' ||
        !e.best ||
        e.fen !== toFen(pos.value) ||
        turn.value !== control.side.value
      )
        return notify('请先收束我方实盘分析，关闭其他自动操作')
      const item = { task: e.task, move: e.best, fen: e.fen }
      if (
        window.confirm(
          '仅向已选窗口提交 ' + item.move + ' 这一手？回读后将自动关闭。',
        )
      )
        control.toggle(item)
    },
    syncReader,
    switchVariant,
    follow: (id) =>
      safe(async () => {
        ui.choices = null
        await native('follow', { id })
      }),
    action,
    returnToSource: () =>
      safe(() => native('returnToSource', { session: ui.session })),
    stop,
    pause,
    crop,
    applyCrop,
    clearAnchor,
    selectReader,
    selectTurn,
    accept,
    replacePosition,
    reanchor,
    pauseForDialog,
    resumeDialog,
    saveProfile,
    useProfile,
    removeProfile,
    samples,
    mark,
    event,
  }
}
