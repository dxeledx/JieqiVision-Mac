<script setup>
import NumberField from './NumberField.vue'
import { computed, ref, inject, watch, nextTick, onMounted } from 'vue'
import CloudBook from './CloudBook.vue'
import { windows } from '../native'
import { darkEvent, labelEvent } from './records.js'
import { notation, team } from './position.js'
import { grade, stateOf } from './notation.js'
import { lessons } from './lessons.js'
const {
  s,
  prefs,
  scoreText,
  scoreTone,
  mySide,
  myScore,
  link,
  pos,
  current,
  variant,
  exercise,
  line,
  book,
  report,
  openDialog,
  move,
  jump,
  visit,
  bookmark,
  viewEvaluation,
  darkCorrection,
  mySide: viewer,
  changeBranch,
  practice,
  leavePractice,
  review,
} = inject('studio')
const view = ref('line'),
  stars = ref(false)
const showEvent = computed(
  () => s.ai === 'off' && darkEvent(s.doc, s.doc.cursor),
)
const notes = ref(null)
const rows = computed(() =>
  line.value.slice(1).map((id, i) => {
    const n = s.doc.nodes[id],
      p = s.doc.nodes[n.parent]
    return {
      id,
      num: i + 1,
      ...n,
      grade: grade(p, n),
      red: p.fen.split(' ')[1] === 'w',
    }
  }),
)
const links = computed(() =>
  current.value.children.map((id) => ({ id, label: s.doc.nodes[id].label })),
)
const readonly = computed(() => !!link.ui.mode || !!s.review || !!s.training)
const swings = computed(() =>
  report.value
    .filter((g) => g.loss >= 35 && g.mark !== '首选')
    .sort((a, b) => b.loss - a.loss),
)
const graph = computed(() => {
  const pts = [],
    ids = line.value
  for (let i = 0; i < ids.length; i++) {
    const sc = s.doc.nodes[ids[i]].score
    if (sc)
      pts.push({
        id: ids[i],
        i,
        x: 10 + (300 * i) / Math.max(1, ids.length - 1),
        y: 67 - Math.tanh(myScore(sc) / 630) * 56,
        score: sc,
      })
  }
  return pts
})
const graphPaths = computed(() => {
  const paths = { solid: [], gap: [] }
  const points = graph.value
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (a.score.model !== b.score.model) continue
    const segments = b.i === a.i + 1 ? paths.solid : paths.gap
    segments.push(`M${a.x} ${a.y}L${b.x} ${b.y}`)
  }
  return { solid: paths.solid.join(' '), gap: paths.gap.join(' ') }
})
function selectGraph(e) {
  if (s.review || s.training) return
  const box = e.currentTarget.getBoundingClientRect()
  const ratio = (((e.clientX - box.left) * 320) / box.width - 10) / 300
  visit(
    line.value[
      Math.max(
        0,
        Math.min(
          line.value.length - 1,
          Math.round(ratio * (line.value.length - 1)),
        ),
      )
    ],
  )
}
function scroll() {
  nextTick(() =>
    notes.value
      ?.querySelector('.current-node')
      ?.scrollIntoView({ block: 'nearest' }),
  )
}
watch(() => s.doc.cursor, scroll)
onMounted(scroll)
</script>
<template>
  <div class="pane">
    <template v-if="s.tab === 'score'">
      <div class="seg wide">
        <button :class="{ on: view === 'line' }" @click="view = 'line'">
          着法与变着
        </button>
        <button :class="{ on: view === 'book' }" @click="view = 'book'">
          开局库
        </button>
      </div>
      <template v-if="view === 'line'">
        <div class="row">
          <b class="grow ellipsis">{{ s.doc.title }}</b>
          <button
            class="small"
            @click="openDialog('import')"
            :disabled="readonly"
          >
            导入
          </button>
          <button class="small" @click="openDialog('save')">保存</button>
        </div>
        <div class="row spread">
          <button class="quiet" @click="bookmark" :disabled="!!s.preview">
            <i
              class="mdi"
              :class="
                current.bookmark ? 'mdi-bookmark' : 'mdi-bookmark-outline'
              "
            ></i
            >{{ current.bookmark ? '已标记' : '标记本手' }}
          </button>
          <label class="switch"
            ><input type="checkbox" v-model="stars" /><span></span
            >只看书签</label
          >
        </div>
        <p v-if="link.ui.mode" class="muted smalltext">
          点击历史着法可在副本回看，实盘会继续跟随。
        </p>
        <div class="sheet" ref="notes">
          <div class="map-head">
            <span>步</span><span>着法</span><span>评分</span><span>标记</span>
          </div>
          <button
            class="start-row"
            :disabled="!!s.review || !!s.training"
            :class="{ 'current-node': !s.doc.cursor }"
            @click="visit(0)"
          >
            初始局面<span class="spacer"></span
            >{{
              s.doc.nodes[0].children.length > 1
                ? s.doc.nodes[0].children.length + ' 个分支'
                : ''
            }}
          </button>
          <button
            v-for="r in stars ? rows.filter((item) => item.bookmark) : rows"
            :key="r.id"
            :disabled="!!s.review || !!s.training"
            class="move-row"
            :class="{ 'current-node': s.doc.cursor === r.id }"
            @click="visit(r.id)"
          >
            <span class="mono muted">{{ r.num }}</span>
            <span
              class="ellipsis"
              :class="r.red ? 'red' : 'black'"
              :title="r.label"
              ><i v-if="r.bookmark" class="mdi mdi-bookmark"></i>{{ r.label }}
              <i v-if="r.children.length > 1" class="mdi mdi-source-branch"></i
              ><i v-if="r.comment" class="mdi mdi-comment-outline"></i
            ></span>
            <span
              class="smalltext mono"
              :class="scoreTone(r.score)"
              title="我方得分"
              >{{ r.score ? scoreText(r.score) : '—' }}</span
            >
            <span class="smalltext" :class="{ danger: r.grade?.loss > 100 }">{{
              r.mark || r.grade?.mark || ''
            }}</span>
          </button>
          <div v-if="!rows.length" class="empty-mini">
            走第一步开始记录。回到任意一步改走，原来的变化会保留。
          </div>
        </div>
        <div v-if="showEvent" class="row spread">
          <span class="smalltext">{{ labelEvent(s.doc, s.doc.cursor) }}</span>
          <button v-if="!readonly" class="small" @click="darkCorrection">
            校正揭示
          </button>
        </div>
        <div class="row spread" v-if="!readonly && s.doc.cursor > 0">
          <button class="quiet" @click="jump(current.parent)">
            <i aria-hidden="true" class="mdi mdi-arrow-up-left"></i>返回上一步
          </button>
          <button class="quiet danger" @click="openDialog('prune')">
            删除此分支
          </button>
        </div>
        <div v-if="links.length && !readonly">
          <div class="group-heading">
            <h3>后续着法</h3>
            <span class="muted smalltext">点星号设为主线</span>
          </div>
          <div class="row alternate" v-for="(r, i) in links" :key="r.id">
            <button class="grow" @click="jump(r.id)">
              {{ i === 0 ? '主线' : '分支 ' + i }}　{{ r.label }}
            </button>
            <button
              class="icon mini"
              @click="changeBranch(r.id, 'promote')"
              title="设为主线"
            >
              <i
                aria-hidden="true"
                class="mdi"
                :class="i === 0 ? 'mdi-star' : 'mdi-star-outline'"
              ></i>
            </button>
          </div>
        </div>
        <div class="group">
          <div class="group-heading">
            <h3>{{ current.label }} · 批注</h3>
          </div>
          <div class="seg wide" v-if="s.doc.cursor">
            <button
              v-for="m in ['!!', '!', '!?', '?!', '?', '??']"
              :class="{ on: current.mark === m }"
              @click="current.mark = current.mark === m ? '' : m"
              :key="m"
            >
              {{ m }}
            </button>
          </div>
          <textarea
            v-model="current.comment"
            maxlength="4000"
            rows="3"
            placeholder="记录想法。右键拖动可在棋盘画箭头。"
          ></textarea>
          <button
            class="textlink"
            v-if="current.arrows?.length"
            @click="
              ($event) => {
                current.arrows = []
                s.doc.date = Date.now()
              }
            "
          >
            清除本步标记
          </button>
        </div>
      </template>
      <template v-else>
        <div class="group-heading">
          <h3>当前局面的开局着法</h3>
          <button class="textlink" @click="openDialog('book')">管理</button>
        </div>
        <CloudBook v-if="!windows" compact />
        <div v-for="b in book" :key="b.move" class="alternate row">
          <div class="grow">
            <b>{{ b.label }}</b>
            <p class="smalltext muted">
              {{ b.title }} · {{ b.own ? '自选 ' + b.priority : '常见开局' }}
            </p>
          </div>
          <button
            class="small"
            :disabled="readonly || s.ai !== 'off'"
            @click="move(b.move)"
          >
            走此步
          </button>
        </div>
        <p v-if="!book.length" class="empty-mini">
          此局面还没有入库着法，可以从候选中选择，或手动输入。
        </p>
        <label class="switch"
          ><input type="checkbox" v-model="prefs.book" /><span></span
          >本地电脑优先走自选库</label
        >
        <p class="muted smalltext">优先级越高越先选用。不影响投屏自动走棋。</p>
      </template>
    </template>
    <template v-else-if="s.training">
      <div class="summary">
        <h3>
          {{
            s.training.backup
              ? '一步杀 · 第 ' + (s.training.index + 1) + ' 题'
              : '错着重练'
          }}
          · {{ team(pos.turn) }}走棋
        </h3>
        <p>
          {{
            s.training.backup
              ? '在棋盘上走出唯一能立即将死对方的着法。'
              : '找出当时引擎推荐的着法。尝试不会改动原棋谱。'
          }}
        </p>
        <p v-if="s.training.won" class="good">
          答对了！首选 {{ s.training.answer }}
        </p>
        <p v-else>已尝试 {{ s.training.tries }} 次</p>
      </div>
      <button
        v-if="s.training.backup && s.training.won"
        class="standard solid"
        @click="exercise((s.training.index + 1) % lessons[variant].length)"
      >
        下一题
      </button>
      <div class="actions">
        <button class="standard" @click="s.training.hint = !s.training.hint">
          {{ s.training.hint ? '隐藏' : '显示' }}提示
        </button>
        <button class="standard solid" @click="leavePractice">返回复盘</button>
      </div>
    </template>
    <template v-else>
      <section v-if="!link.ui.mode && !s.review" class="lesson-group">
        <div class="group-heading">
          <h3>一步杀练习</h3>
          <span class="muted smalltext">{{
            variant === 'jieqi' ? '揭棋 · 明子残局' : '象棋 · 基础杀法'
          }}</span>
        </div>
        <div class="actions lessons">
          <button
            v-for="(_, i) in lessons[variant]"
            :class="{ solved: s.solved[variant + i] }"
            @click="exercise(i)"
            :key="i"
          >
            {{ i + 1 }}
          </button>
        </div>
      </section>
      <div class="group-heading">
        <h3>局势曲线</h3>
        <span class="muted smalltext"
          >我方（{{ team(mySide) }}）· 点选跳转</span
        >
      </div>
      <div class="chart">
        <div class="row good smalltext">
          我方占优<span class="spacer"></span
          ><b>{{ current.score ? scoreText(current.score) : '' }}</b>
        </div>
        <svg viewBox="0 0 320 134" @click="selectGraph">
          <rect
            x="0"
            y="0"
            width="320"
            height="67"
            fill="var(--accent)"
            opacity=".06"
          />
          <path
            d="M0 15H320M0 119H320M0 67H320"
            stroke="currentColor"
            stroke-width=".7"
            opacity=".25"
            stroke-dasharray="4 5"
          />
          <path
            :d="graphPaths.solid"
            stroke="var(--accent)"
            stroke-linejoin="round"
            fill="none"
            stroke-width="2.3"
          />
          <path
            v-if="graphPaths.gap"
            :d="graphPaths.gap"
            stroke="var(--accent)"
            stroke-dasharray="3 2"
            stroke-width="1.6"
            fill="none"
          ><title>虚线之间有未评分的局面</title></path>
          <circle
            v-for="pt in graph"
            :key="pt.id"
            :cx="pt.x"
            :cy="pt.y"
            :r="pt.id === s.doc.cursor ? 5 : 2.2"
            :fill="myScore(pt.score) >= 0 ? 'var(--accent)' : 'var(--red)'"
          >
            <title>第 {{ pt.i }} 步 {{ scoreText(pt.score) }}</title>
          </circle>
          <path
            :d="
              'M' +
              (10 +
                (300 * line.indexOf(s.doc.cursor)) /
                  Math.max(1, line.length - 1)) +
              ' 3v128'
            "
            stroke="var(--accent)"
            stroke-width="1.3"
            stroke-dasharray="3 4"
          />
        </svg>
        <div class="row smalltext muted">
          对方占优<span class="spacer"></span>
          <span v-if="graphPaths.gap">虚线为缺评区间 · </span>{{ graph.length }} /
          {{ line.length }} 个局面已分析
        </div>
      </div>
      <div class="row">
        <button
          class="standard solid grow"
          @click="review"
          :disabled="!s.review && (!!link.ui.mode || !rows.length)"
        >
          <i
            aria-hidden="true"
            class="mdi"
            :class="s.review ? 'mdi-stop' : 'mdi-chart-line'"
          ></i
          >{{
            s.review
              ? (s.review.auto ? '停止补评 ' : '停止复盘 ') + s.review.done + '/' + s.review.count
              : '全局复盘'
          }}
        </button>
        <NumberField
          v-model="prefs.reviewMs"
          label="每步复盘毫秒"
          :min="100"
          :max="60000"
          unit="ms"
          :disabled="!!s.review"
        />
      </div>
      <div
        v-if="s.doc.evaluations?.length && !link.ui.mode && !s.review"
        class="field"
      >
        <span>历史评分</span>
        <select
          title="恢复一份棋局评分"
          value=""
          @change="
            ($event) => {
              viewEvaluation(+$event.target.value)
              $event.target.value = ''
            }
          "
        >
          <option disabled value="">切换记录</option>
          <option v-for="(ev, i) in s.doc.evaluations" :value="i" :key="i">
            {{ ev.title }} · {{ new Date(ev.date).toLocaleTimeString() }}
          </option>
        </select>
      </div>
      <p v-if="link.ui.mode || !rows.length" class="muted smalltext">
        {{
          link.ui.mode
            ? windows
              ? '终局后自动补评缺失局面。停止跟随后可重新复盘全局。'
              : '停止跟随后可对本局完整复盘。'
            : '先对弈几步或导入一份棋谱。'
        }}
      </p>
      <div class="group">
        <div class="group-heading">
          <h3>着法质量</h3>
          <span class="smalltext muted">已比较 {{ report.length }} 步</span>
        </div>
        <div class="stats-table">
          <div>
            <b>阵营</b><span>首选</span><span>疑问</span><span>失误</span>
          </div>
          <div v-for="red in [true, false]" :key="String(red)">
            <b :class="{ red }">{{ red ? '红方' : '黑方' }}</b>
            <span v-for="mark in ['首选', '疑问', '失误']" :key="mark">{{
              report.filter((e) => e.red === red && e.mark === mark).length
            }}</span>
          </div>
        </div>
        <p class="muted smalltext">
          按着法前后的引擎分数变化粗估。{{
            variant === 'jieqi'
              ? '涉及翻子和暗吃的步骤不计入失分。'
              : '回合用时会影响评价。'
          }}
        </p>
      </div>
      <section class="group">
        <div class="group-heading"><h3>关键转折</h3></div>
        <div v-for="t in swings" class="swing row" :key="t.idx">
          <button class="grow" :disabled="readonly" @click="jump(t.idx)">
            <b>{{ t.number }}. {{ t.label }}</b
            ><span class="danger"> −{{ t.loss }}</span>
            <p class="smalltext muted" v-if="t.best">
              推荐
              {{ notation(stateOf(s.doc, s.doc.nodes[t.idx].parent), t.best) }}
            </p>
          </button>
          <button
            class="small"
            v-if="t.best"
            :disabled="readonly"
            @click="practice(t)"
          >
            重练
          </button>
        </div>
        <p class="muted smalltext" v-if="!swings.length">
          尚未发现明显的分数变化。
        </p>
      </section>
    </template>
  </div>
</template>
