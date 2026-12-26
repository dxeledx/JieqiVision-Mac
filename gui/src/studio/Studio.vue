<script setup>
import { windows } from '../native'
import { provide, computed, onMounted, onUnmounted } from 'vue'
import { useStudio } from './useStudio.js'
import ContinueSetup from './ContinueSetup.vue'
import Board from './Board.vue'
import Analysis from './Analysis.vue'
import Connect from './Connect.vue'
import Scores from './Scores.vue'
import Dialogs from './Dialogs.vue'
import Editor from './Editor.vue'
import { team, modeTitle, darkCount, notation, side } from './position.js'
import './studio.css'
import MacDesk from './MacDesk.vue'
import { useLayout } from './useLayout.js'
const api = useStudio()
provide('studio', api)
const desk = windows ? null : useLayout(api)
provide('desk', desk)
const {
  s,
  prefs,
  scoreText,
  scoreTone,
  mySide,
  pos,
  current,
  variant,
  evalOf: score,
  meterScore,
  link,
  e,
  result,
  check,
  line,
  step,
  jump,
  replay,
  undo,
  openDialog,
  changeMode,
  edit,
  notify,
} = api
const ui = link.ui
const tabs = [
  ['analysis', '分析', 'chart-timeline-variant'],
  ['link', '连线', 'monitor-screenshot'],
  ['score', '棋谱', 'book-open-page-variant-outline'],
  ['review', '复盘', 'chart-line'],
]
const players = computed(() =>
  s.flipped ? ['red', 'black'] : ['black', 'red'],
)
// 色条沿红黑座位排列，数字取我方视角。两者分别计算，避免重复翻转。
// 色条可延续此前的评分，数字、主线和箭头只采用当前结果。
const value = computed(() =>
  meterScore.value
    ? Math.round(50 + 47 * Math.tanh(meterScore.value.cp / 620))
    : 50,
)
const desc = computed(() =>
  score.value
    ? scoreText(score.value)
    : e.phase === 'thinking'
      ? '计算中'
      : '暂无评分',
)
const suggestion = computed(() => {
  const m =
    e.fen === current.value.fen
      ? e.best || e.pv[0]?.pv[0] || e.live[0]?.pv[0]
      : score.value?.move
  return m ? notation(pos.value, m) : '—'
})
const phase = computed(
  () =>
    ({
      ready: '就绪',
      thinking: '计算中',
      off: '待命',
      error: '未连接',
      recovering: '重连中',
      booting: '加载中',
      stopping: '切换中',
    })[e.phase] || '就绪',
)
const locked = computed(
  () => !!(ui.mode || s.review || s.training || s.editing || s.autoReplay),
)
function clockText(seconds) {
  return (
    String(Math.floor(seconds / 60)).padStart(2, '0') +
    ':' +
    String(Math.floor(seconds % 60)).padStart(2, '0')
  )
}
function controlled(c) {
  return s.ai === 'both' || s.ai === c
}
function remaining(c) {
  return pos.value.cells.filter((v) => side(v) === c).length
}
function action(fn) {
  s.showTools = false
  fn()
}
function outside(event) {
  if (!event.target.closest('.dropdown')) s.showTools = false
}
onMounted(() => document.addEventListener('pointerdown', outside))
onUnmounted(() => document.removeEventListener('pointerdown', outside))
</script>
<template>
  <div
    class="studio"
    :class="{ floating: s.compact, mac: !windows, contrast: prefs.contrast }"
    :style="desk?.style"
    lang="zh-CN"
    :data-theme="prefs.theme"
  >
    <div
      v-if="ui.choices?.length"
      class="win-targets"
      @click.self="ui.choices = null"
    >
      <section role="dialog" aria-label="选择窗口">
        <div class="row spread">
          <b>选择游戏或投屏窗口</b>
          <button class="small" @click="ui.choices = null">取消</button>
        </div>
        <button
          class="standard"
          v-for="item in ui.choices"
          :key="item.id"
          @click="link.follow(item.id)"
        >
          {{ item.title }}
        </button>
      </section>
    </div>
    <template v-if="s.compact">
      <div class="float-head row">
        <img src="../assets/studio-badge.png" width="27" height="27" alt="" />
        <b>{{ modeTitle(variant) }}</b
        ><span class="muted smalltext ellipsis">{{
          ui.mode ? ui.label : '本地分析'
        }}</span>
        <span class="spacer"></span>
        <button class="icon" title="翻转" @click="s.flipped = !s.flipped">
          <i aria-hidden="true" class="mdi mdi-swap-vertical"></i>
        </button>
        <button class="icon" title="恢复完整窗口 ⌘⇧M" @click="api.compact">
          <i aria-hidden="true" class="mdi mdi-arrow-expand"></i>
        </button>
      </div>
      <div class="float-body">
        <div class="float-score row">
          <b :class="pos.turn">{{
            ui.mode && !ui.known ? '轮次待定' : team(pos.turn) + '走'
          }}</b>
          <strong>{{
            result || (!ui.mode || ui.known ? suggestion : '')
          }}</strong>
          <span class="spacer"></span
          ><b :class="scoreTone(score)" title="我方得分">{{ desc }}</b>
        </div>
        <div class="game-board">
          <div class="meter" :class="{ flipped: s.flipped }">
            <div :style="{ height: value + '%' }"></div>
          </div>
          <Board />
        </div>
        <div class="float-msg row">
          <span
            class="dot"
            :class="{ idle: ui.mode && ui.phase !== 'locked' }"
          ></span>
          <span class="ellipsis" v-if="desk">{{ desk.task }}</span
          ><b class="good" v-if="desk?.time">{{ desk.time }}</b>
          <span class="ellipsis" v-else>{{
            ui.mode
              ? link.control.armed.value
                ? link.control.hint.value
                : ui.message
              : phase
          }}</span>
          <span class="spacer"></span
          ><span v-if="ui.mode">{{ desk?.signal || ui.count + ' 枚' }}</span>
        </div>
      </div>
      <div class="float-foot">
        <button
          v-if="!ui.mode"
          class="small solid"
          @click="link.action('pick')"
        >
          选择窗口
        </button>
        <template v-else>
          <template v-if="!ui.known || ui.estimated"
            ><button
              v-for="color in ['red', 'black']"
              :key="color"
              class="small"
              @click="link.selectTurn(color)"
            >
              {{ team(color) }}走
            </button></template
          >
          <button class="small" v-if="ui.mode === 'live'" @click="link.pause">
            {{ ui.paused ? '继续' : '暂停' }}
          </button>
          <button class="small danger" @click="link.stop">停止</button>
        </template>
        <button
          v-if="
            ui.mode === 'live' &&
            (link.control.armed.value || (ui.known && !ui.estimated))
          "
          class="small"
          :class="{ pale: link.control.armed.value }"
          :disabled="!link.control.armed.value && !link.actionable.value"
          @click="link.control.toggle"
        >
          {{
            link.control.armed.value
              ? '关自动'
              : '自动 · ' + team(link.control.side.value)[0]
          }}
        </button>
        <button
          class="small stop-all"
          v-if="
            !windows && (link.control.armed.value || link.series.state.armed)
          "
          @click="api.emergency"
        >
          急停
        </button>
        <button class="small" v-else @click="api.compact">展开</button>
      </div>
    </template>
    <MacDesk v-else-if="!windows" />
    <template v-else>
      <header class="studio-top">
        <div class="identity">
          <img
            src="../assets/studio-badge.png"
            alt=""
            width="35"
            height="35"
          /><strong>棋眸</strong><span class="roman-name">QiMou</span>
        </div>
        <div class="seg mode-switch" aria-label="棋种">
          <button
            v-for="m in ['jieqi', 'xiangqi']"
            :key="m"
            :class="{ on: variant === m }"
            :disabled="s.editing || s.review || s.training || s.pending"
            @click="changeMode(m)"
          >
            {{ modeTitle(m) }}
          </button>
        </div>
        <i class="divider"></i>
        <button
          class="tb"
          title="新建棋局 ⌘N"
          :disabled="!!s.editing"
          @click="openDialog('new')"
        >
          <i aria-hidden="true" class="mdi mdi-plus-circle-outline"></i>新局
        </button>
        <button
          class="tb"
          title="编辑局面 ⌘E"
          :disabled="!!ui.mode || !!s.training || !!s.review || !!s.editing"
          @click="edit"
        >
          <i aria-hidden="true" class="mdi mdi-pencil-box-outline"></i>摆棋
        </button>
        <button class="tb" title="翻转棋盘 ⌘F" @click="s.flipped = !s.flipped">
          <i aria-hidden="true" class="mdi mdi-swap-vertical"></i>翻转
        </button>
        <button
          class="tb"
          title="本机棋谱库"
          :disabled="!!s.editing"
          @click="openDialog('library')"
        >
          <i aria-hidden="true" class="mdi mdi-bookshelf"></i>棋谱库
        </button>
        <div class="spacer"></div>
        <div class="dropdown">
          <div class="split" :class="{ connected: ui.mode === 'live' }">
            <button
              :disabled="!!s.editing"
              @click="
                ui.mode === 'live' ? (s.tab = 'link') : link.action('pick')
              "
              title="选择游戏或投屏窗口 ⌘L"
            >
              <i
                aria-hidden="true"
                class="mdi"
                :class="
                  ui.mode === 'live' ? 'mdi-monitor-check' : 'mdi-monitor-share'
                "
              ></i
              >{{
                ui.mode === 'live'
                  ? ui.paused
                    ? '已暂停'
                    : '窗口连线'
                  : '选择窗口'
              }}
            </button>
            <button
              title="选择识别来源"
              @click="s.showTools = s.showTools === 'source' ? false : 'source'"
            >
              <i aria-hidden="true" class="mdi mdi-chevron-down"></i>
            </button>
          </div>
          <div v-if="s.showTools === 'source'" class="menu">
            <button @click="link.action('pick')">
              <i aria-hidden="true" class="mdi mdi-monitor"></i>选择窗口<kbd
                >⌘L</kbd
              >
            </button>
            <button @click="link.action('photo')">
              <i aria-hidden="true" class="mdi mdi-image-outline"></i
              >打开棋盘图片<kbd>⌘O</kbd>
            </button>
            <button @click="link.action('clip')">
              <i aria-hidden="true" class="mdi mdi-clipboard-outline"></i
              >识别剪贴板图片<kbd>⌘I</kbd>
            </button>
            <button v-if="ui.mode" class="danger" @click="action(link.stop)">
              停止识别<kbd>⌘.</kbd>
            </button>
          </div>
        </div>
        <button
          class="icon"
          title="悬浮棋盘 ⌘⇧M"
          :disabled="(!!locked && !ui.mode) || s.ai !== 'off' || !!s.preview"
          @click="api.compact"
        >
          <i
            aria-hidden="true"
            class="mdi mdi-picture-in-picture-bottom-right-outline"
          ></i>
        </button>
        <button
          class="icon"
          title="参数与外观 ⌘,"
          @click="openDialog('settings')"
        >
          <i aria-hidden="true" class="mdi mdi-cog-outline"></i>
        </button>
        <div class="dropdown">
          <button
            class="icon"
            title="更多工具"
            @click="s.showTools = s.showTools === 'more' ? false : 'more'"
          >
            <i aria-hidden="true" class="mdi mdi-dots-horizontal"></i>
          </button>
          <div v-if="s.showTools === 'more'" class="menu">
            <button @click="openDialog('save')">保存与导出<kbd>⌘S</kbd></button>
            <button @click="openDialog('import')">导入棋谱<kbd>⌘U</kbd></button>
            <button @click="openDialog('fen')">输入 FEN</button>
            <button @click="action(api.copyFen)">复制 FEN</button>
            <button
              @click="
                action(() => {
                  current.arrows = []
                  s.doc.date = Date.now()
                })
              "
            >
              清除标记
            </button>
            <hr />
            <button @click="openDialog('book')">开局库</button>
            <button @click="openDialog('log')">引擎与连接记录</button>
            <button @click="openDialog('help')">快捷键与使用说明</button>
            <button v-if="!windows" @click="openDialog('classic')">
              经典揭棋界面
            </button>
          </div>
        </div>
      </header>
      <main class="workspace">
        <section class="left-board">
          <div class="board-set">
            <div
              class="seats"
              v-for="(color, i) in players"
              :key="color"
              :style="{ gridRow: i ? 3 : 1 }"
            >
              <span class="disc" :class="color">{{
                color === 'red' ? '红' : '黑'
              }}</span>
              <b>{{
                controlled(color) ? api.model.value.short : s.doc.players[color]
              }}</b>
              <span
                v-if="
                  !s.editing &&
                  !result &&
                  pos.turn === color &&
                  (!ui.mode || ui.known)
                "
                class="active-side"
                :class="{ red: color === 'red' }"
                >{{ check ? '被将军' : '行棋' }}</span
              >
              <span
                v-if="
                  link.control.armed.value && link.control.side.value === color
                "
                class="pill"
                >我方</span
              >
              <span class="spacer"></span>
              <span v-if="!s.editing" class="seat-material"
                >{{ remaining(color) }} 子<span v-if="variant === 'jieqi'">
                  · {{ darkCount(pos.cells, color) }} 暗</span
                ></span
              >
              <button
                v-if="s.playClock.active"
                title="暂停或继续计时"
                class="clock"
                :class="{ danger: s.playClock[color] < 30 }"
                @click="api.pauseClock"
              >
                <i
                  aria-hidden="true"
                  class="mdi"
                  :class="s.playClock.paused ? 'mdi-play' : 'mdi-timer-outline'"
                ></i
                >{{ clockText(s.playClock[color]) }}
              </button>
            </div>
            <div class="game-board">
              <div
                class="meter"
                :title="meterScore?.previous ? '沿用最近一次分析结果' : '我方得分（' + team(mySide) + '） ' + desc"
                :class="{ flipped: s.flipped }"
              >
                <div :style="{ height: value + '%' }"></div>
              </div>
              <Board />
              <div
                v-if="
                  result &&
                  !s.editing &&
                  !s.training &&
                  (!ui.mode || ui.phase === 'locked')
                "
                class="result"
              >
                {{ result }}
              </div>
            </div>
          </div>
          <div class="bottom-controls" v-if="s.preview">
            <button class="small" @click="api.hidePreview">退出试走</button>
            <button
              class="icon"
              :disabled="!s.preview.index"
              @click="api.showVariation(s.preview.seq, s.preview.index - 1)"
            >
              <i aria-hidden="true" class="mdi mdi-chevron-left"></i>
            </button>
            <b>变化 {{ s.preview.index }} / {{ s.preview.seq.length }}</b>
            <button
              class="icon"
              :disabled="s.preview.index >= s.preview.seq.length"
              @click="api.showVariation(s.preview.seq, s.preview.index + 1)"
            >
              <i aria-hidden="true" class="mdi mdi-chevron-right"></i>
            </button>
            <button
              class="small solid"
              :disabled="!s.preview.index"
              @click="api.keepVariation"
            >
              加入棋谱
            </button>
          </div>
          <div v-else-if="ui.mode" class="bottom-controls live">
            <span class="dot" :class="{ idle: ui.phase !== 'locked' }"></span>
            <b :title="ui.detail" class="ellipsis">{{ ui.message }}</b>
            <span class="spacer"></span>
            <button v-if="ui.mode === 'live'" class="small" @click="link.pause">
              {{ ui.paused ? '继续跟随' : '暂停' }}
            </button>
            <button class="small" @click="link.crop">框选棋盘</button>
            <button class="small danger" @click="link.stop">停止</button>
          </div>
          <div v-else-if="s.editing" class="bottom-controls">
            <span>选择棋子后点交点放置，再点一次移除</span>
          </div>
          <div v-else-if="s.training" class="bottom-controls">
            <button class="small" @click="api.leavePractice">返回复盘</button>
          </div>
          <div v-else class="bottom-controls">
            <button
              class="icon"
              :disabled="locked || !s.doc.cursor"
              title="悔棋（保留为变着）"
              @click="undo"
            >
              <i aria-hidden="true" class="mdi mdi-undo-variant"></i>
            </button>
            <i class="divider"></i>
            <button
              class="icon"
              title="回到开局"
              :disabled="!s.doc.cursor || locked"
              @click="step(-Infinity)"
            >
              <i aria-hidden="true" class="mdi mdi-skip-backward"></i>
            </button>
            <button
              class="icon"
              title="上一步 ←"
              :disabled="!s.doc.cursor || locked"
              @click="step(-1)"
            >
              <i aria-hidden="true" class="mdi mdi-chevron-left"></i>
            </button>
            <span class="counter"
              >{{ line.indexOf(s.doc.cursor) }} / {{ line.length - 1 }}</span
            >
            <button
              class="icon"
              title="下一步 →"
              :disabled="!current.children.length || locked"
              @click="step(1)"
            >
              <i aria-hidden="true" class="mdi mdi-chevron-right"></i>
            </button>
            <button
              class="icon"
              title="最后一步"
              :disabled="!current.children.length || locked"
              @click="step(Infinity)"
            >
              <i aria-hidden="true" class="mdi mdi-skip-forward"></i>
            </button>
            <i class="divider"></i>
            <button
              class="icon"
              title="自动播放棋谱"
              :disabled="s.doc.nodes.length < 2 || !!s.review"
              @click="replay"
            >
              <i
                aria-hidden="true"
                class="mdi"
                :class="s.autoReplay ? 'mdi-pause' : 'mdi-play'"
              ></i>
            </button>
          </div>
        </section>
        <aside class="studio-side">
          <Editor v-if="s.editing" />
          <template v-else>
            <nav class="tabs">
              <button
                v-for="[key, title, icon] in tabs"
                :key="key"
                :class="{ on: s.tab === key }"
                @click="s.tab = key"
                :disabled="!!s.training && key !== 'review'"
              >
                <i aria-hidden="true" class="mdi" :class="'mdi-' + icon"></i
                >{{ title
                }}<span v-if="key === 'link' && ui.mode" class="dot"></span>
              </button>
            </nav>
            <div class="side-scroll" :key="s.tab">
              <Analysis v-if="s.tab === 'analysis'" />
              <Connect v-else-if="s.tab === 'link'" />
              <Scores v-else />
            </div>
          </template>
        </aside>
      </main>
      <footer class="studio-status">
        <button @click="openDialog('log')" :title="e.detail || e.id">
          <span
            class="dot"
            :class="{ idle: !['thinking', 'ready'].includes(e.phase) }"
          ></span
          >{{ api.model.value.short }} · {{ modeTitle(variant)
          }}<span>{{ phase }}</span>
        </button>
        <i class="divider"></i>
        <span v-if="ui.mode"
          >{{ ui.label }} · {{ ui.method || ui.message }}</span
        >
        <span v-else class="ellipsis">{{ s.doc.title }}</span>
        <span class="spacer"></span>
        <span v-if="score && !s.training" :class="scoreTone(score)"
          >{{ score.mate ? desc : '我方得分 ' + desc
          }}<span v-if="score.depth"> · {{ score.depth }} 层</span></span
        >
        <button @click="api.copyFen" title="复制当前局面">
          <i aria-hidden="true" class="mdi mdi-content-copy"></i>复制 FEN
        </button>
        <button @click="openDialog('help')" title="快捷键与帮助">
          <i aria-hidden="true" class="mdi mdi-help-circle-outline"></i>
        </button>
      </footer>
    </template>
    <Dialogs /><ContinueSetup v-if="s.modal === 'series'" />
    <div
      class="studio-toast"
      role="status"
      v-if="s.toast"
      :class="{ error: s.toastError }"
    >
      {{ s.toast }}
    </div>
  </div>
</template>
