"""Check final-only analysis, live progress, search limits and opponent filtering against a real UCI process."""
import json
import tempfile
import time
from pathlib import Path

import app
from test_windows import fixture, REGION


def check(host):
    w = host.window
    sent = []
    send = host.engine.send

    def record(cmd, **options):
        send(cmd, **options)
        if cmd.startswith("go "):
            sent.append(cmd)

    def wait(predicate):
        for _ in range(100):
            if predicate():
                return
            time.sleep(.1)
        raise AssertionError((sent, w.evaluate_js("document.body.innerText.slice(-400)")))

    def prefs():
        return json.loads(w.evaluate_js("localStorage.getItem('jq2:prefs') || '{}'"))

    def meter_height():
        return w.evaluate_js("document.querySelector('.game-board .meter > div').style.height")

    def board_state():
        return json.loads(w.evaluate_js("""(() => JSON.stringify({
          arrows: document.querySelectorAll('.study-board path[marker-end]').length,
          rows: document.querySelectorAll('.variations .variation').length,
          running: !!document.querySelector('.pane .actions .mdi-stop-circle-outline'),
          metrics: [...document.querySelectorAll('.metrics b')].map(el => el.innerText.trim())
        }))()"""))

    def set_opponent(enabled):
        w.run_js("""(() => {
          const label = [...document.querySelectorAll('.search-controls label.switch')]
            .find(el => el.innerText.includes('分析对手'))
          label.querySelector('input').click()
        })()""")
        wait(lambda: prefs().get("analyzeOpponent") is enabled)

    def play_move(file1, rank1, file2, rank2):
        w.run_js(f"""(() => {{
          const board = document.querySelector('.study-board')
          board.setPointerCapture = () => {{}}
          const draw = (type, file, rank) => {{
            const pt = new DOMPoint(76 + file * 100, 76 + rank * 100).matrixTransform(board.getScreenCTM())
            board.dispatchEvent(new PointerEvent(type, {{
              bubbles: true, button: 0, pointerId: 1, clientX: pt.x, clientY: pt.y
            }}))
          }}
          draw('pointerdown', {file1}, {rank1})
          draw('pointerup', {file1}, {rank1})
          draw('pointerdown', {file2}, {rank2})
          draw('pointerup', {file2}, {rank2})
        }})()""")

    def choose(mode, value, command):
        w.run_js("document.querySelector('button[title^=参数与外观]').click()")
        wait(lambda: w.evaluate_js("!!document.querySelector('.dialog select')"))
        for label, option in (("搜索上限", mode), ("深度" if mode == "depth" else "每步用时", value)):
            selector = "select" if label == "搜索上限" else "input[type=number]"
            w.run_js(f"""(() => {{
                const field = [...document.querySelectorAll('.dialog .field')].find(el => el.innerText.trim().startsWith('{label}'))
                const input = field.querySelector('{selector}')
                input.value = '{option}'
                input.dispatchEvent(new Event('input', {{bubbles:true}}))
                input.dispatchEvent(new Event('change', {{bubbles:true}}))
            }})()""")
            time.sleep(.2)
        w.run_js("""[...document.querySelectorAll('.dialog button')].find(el => el.innerText.trim() === '应用设置').click()""")
        wait(lambda: sent and sent[-1] == command)
        saved = prefs()
        assert saved['mode'] == mode and saved['depth' if mode == 'depth' else 'ms'] == value
        print(command, flush=True)

    host.engine.send = record
    try:
        wait(lambda: w.evaluate_js("typeof window.onStudyAction === 'function'"))
        assert host.engine.proc is None and not sent
        w.run_js("window.onStudyAction(5)")
        wait(lambda: bool(host.moves.best) and not board_state()["running"])
        assert w.evaluate_js("!document.querySelector('.thinking-time')")
        first = board_state()
        assert len(first["metrics"]) == 3 and all(v != "—" for v in first["metrics"]), first
        assert first["arrows"] >= 1 and first["rows"] >= 1, first
        controls = json.loads(w.evaluate_js("""(() => {
          const labels = [...document.querySelectorAll('.search-controls label.switch')]
          const opponent = labels.find(el => el.innerText.includes('分析对手'))
          const auto = labels.find(el => el.innerText.includes('自动分析'))
          return JSON.stringify({
            opponent: !!opponent,
            checked: opponent ? opponent.querySelector('input').checked : null,
            auto: auto ? auto.querySelector('input').checked : null
          })
        })()"""))
        assert controls == {"opponent": True, "checked": False, "auto": True}, controls

        for size in (None, (960, 680)):
            if size:
                w.resize(*size)
                time.sleep(.4)
            layout = w.evaluate_js("""(() => {
              const row = document.querySelector('.search-controls')
              const box = row.getBoundingClientRect()
              const rects = [...row.children].filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect())
              const inside = rects.every(b => b.left >= box.left - 1 && b.right <= box.right + 1 && b.top >= box.top - 1 && b.bottom <= box.bottom + 1)
              const overlap = rects.some((a, i) => rects.some((b, j) =>
                i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1))
              return row.scrollWidth <= row.clientWidth + 1 && inside && !overlap && rects.length >= 2
            })()""")
            assert layout, (size, w.evaluate_js("document.querySelector('.search-controls').innerText"))

        # 开启开关后对手回合正常搜索；关闭开关只在己方回合自动搜索。
        set_opponent(True)
        go_before = len(sent)
        time.sleep(.25)
        assert len(sent) == go_before, ("toggle on own turn should not restart", sent[-4:])
        opening_height = meter_height()
        play_move(7, 7, 4, 7)  # 红方 h2e2，轮到对手
        wait(lambda: len(sent) > go_before)
        wait(lambda: board_state()["running"])
        assert meter_height() == opening_height, (opening_height, meter_height())
        assert "沿用" in w.evaluate_js("document.querySelector('.game-board .meter').title")
        print("Meter held across move:", opening_height, flush=True)
        wait(lambda: not board_state()["running"] and board_state()["arrows"] >= 1 and board_state()["rows"] >= 1)
        assert "沿用" not in w.evaluate_js("document.querySelector('.game-board .meter').title")
        print("Meter after new evaluation:", meter_height(), flush=True)
        assert prefs()["analyzeOpponent"] is True
        print("Opponent turn analyzed while enabled:", sent[-1], flush=True)

        set_opponent(False)
        wait(lambda: not board_state()["running"] and w.evaluate_js("document.body.innerText.includes('等待我方走棋')"))
        go_after_stop = len(sent)
        time.sleep(.4)
        skipped = board_state()
        assert len(sent) == go_after_stop, ("opponent turn should not search", sent[-4:])
        assert skipped["arrows"] == 0 and skipped["rows"] == 0, skipped
        assert skipped["metrics"] == ["—", "—", "—"], skipped
        print("Opponent turn skipped while disabled:", skipped, flush=True)

        manual_before = len(sent)
        previous_height = meter_height()
        w.run_js("document.querySelector('.pane button .mdi-chart-line').closest('button').click()")
        wait(lambda: len(sent) > manual_before)
        assert meter_height() == previous_height, (previous_height, meter_height())
        wait(lambda: not board_state()["running"] and board_state()["arrows"] >= 1 and board_state()["rows"] >= 1)
        print("Manual analysis still allowed on opponent turn:", sent[-1], flush=True)
        go_before_own = len(sent)
        play_move(7, 0, 6, 2)  # 黑方 h9g7，回到我方红方回合
        wait(lambda: len(sent) > go_before_own)
        wait(lambda: not board_state()["running"] and board_state()["arrows"] >= 1 and board_state()["rows"] >= 1)
        assert prefs()["analyzeOpponent"] is False
        print("Own turn still analyzed after opponent reply:", sent[-1], flush=True)

        frame = host.scan(fixture(), REGION)
        w.run_js("window.onScanStatus({state:'image',label:'test',session:1})")
        w.run_js("window.onScanBoxes(" + json.dumps(frame) + ")")
        wait(lambda: w.evaluate_js("document.body.innerText.includes('图片已识别')"))
        choose("depth", 30, "go depth 30")
        choose("time", 1500, "go movetime 1500")
        # A fixed-time search must not expose intermediate PVs as arrows or
        # candidate rows. Real engines emit many complete info lines during
        # these seconds, but the board only publishes the final bestmove result.
        raw_infos = []
        emit = host.engine.emit

        def capture_emit(name, data):
            text = data.get("text", "") if isinstance(data, dict) else ""
            if name == "onStudioEngine" and text.startswith("info ") and " pv " in text:
                raw_infos.append(text)
            return emit(name, data)

        host.engine.emit = capture_emit

        raw_infos.clear()
        choose("time", 5000, "go movetime 5000")
        w.run_js("""[...document.querySelectorAll('.tabs button')].find(el => el.innerText.trim() === '分析').click()""")
        wait(lambda: w.evaluate_js("document.querySelectorAll('.metrics b').length === 3"))
        wait(lambda: all(value != "—" for value in board_state()["metrics"][:2]))
        first_metrics = board_state()["metrics"]
        progressing = []
        samples = 0
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            state = board_state()
            assert state["running"], state
            assert state["arrows"] == 0 and state["rows"] == 0, state
            assert state["metrics"][0] != "—" and state["metrics"][1] != "—", state
            progressing.append(state["metrics"])
            samples += 1
            time.sleep(.1)
        assert samples >= 25 and len(raw_infos) > 1, (samples, len(raw_infos))
        assert any(entry[:2] != first_metrics[:2] for entry in progressing), progressing
        wait(lambda: bool(host.moves.best))
        wait(lambda: not board_state()["running"])
        final = board_state()
        assert final["arrows"] >= 1 and final["rows"] >= 1, final
        time.sleep(.4)
        assert board_state() == final
        print("Final-only arrows:", samples, "thinking samples,", len(raw_infos), "raw PVs, final", final, flush=True)
        print("Live metrics:", first_metrics[:2], "->", progressing[-1][:2], flush=True)
        check.passed = True
    finally:
        w.destroy()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as path:
        app.HOME = Path(path)
        app.Samples = lambda: __import__('samples').Samples(app.HOME)
        app.main(check)
    assert getattr(check, "passed", False)
