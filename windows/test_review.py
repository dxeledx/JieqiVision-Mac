"""Exercise sparse charts and automatic review in an actual WebView2 game."""
import json
import sys
import tempfile
import time
from pathlib import Path

import app


def check(host):
    w = host.window
    js = w.evaluate_js
    searches = []
    send = host.engine.send
    emit = host.engine.emit
    dropped = []

    def omit_first_review_score(name, data):
        if len(searches) == 5 and data.get('text', '').startswith('info '):
            dropped.append(data['text'])
            return
        emit(name, data)

    def record(cmd, **options):
        if cmd.startswith("go "):
            searches.append(cmd)
        send(cmd, **options)

    def wait(condition):
        for _ in range(300):
            if condition():
                return
            time.sleep(.06)
        raise AssertionError((searches, js("document.body.innerText.slice(-650)")))

    def play(x, y, a, b):
        w.run_js(f"""(() => {{
          const board = document.querySelector('.study-board')
          board.setPointerCapture = () => {{}}
          for (const [file, rank] of [[{x},{y}], [{a},{b}]]) {{
            const p = new DOMPoint(76 + file*100, 76 + rank*100).matrixTransform(board.getScreenCTM())
            for (const type of ['pointerdown','pointerup'])
              board.dispatchEvent(new PointerEvent(type, {{bubbles:true, button:0,
                pointerId:1, clientX:p.x, clientY:p.y}}))
          }}
        }})()""")
        time.sleep(.15)

    def scores():
        return json.loads(js("localStorage.getItem('jq2:last:xiangqi') || '{}'")).get('nodes', [])

    def count():
        return js("document.querySelectorAll('.chart circle').length")

    def gaps():
        return js("""document.querySelector('.chart path[stroke-dasharray="3 2"]')?.getAttribute('d') || ''""")

    host.engine.send = record
    host.engine.emit = omit_first_review_score
    try:
        wait(lambda: js("document.querySelectorAll('.man').length === 32"))
        w.run_js("document.querySelectorAll('.mode-switch button')[1].click()")
        wait(lambda: js("document.querySelector('.engine-chooser select').value.includes('pika')"))
        w.run_js("window.onStudyAction(5)")
        wait(lambda: bool(host.moves.best))
        w.run_js("""[...document.querySelectorAll('.tabs button')].find(el => el.innerText.trim() === '复盘').click()""")
        wait(lambda: count() == 1)
        cycle = [(7,9,6,7), (7,0,6,2), (6,7,7,9), (6,2,7,0)]
        for i, move in enumerate(cycle * 2, 1):
            play(*move)
            if i % 2 == 0 and i < 8:
                wait(lambda: count() == 1 + i//2)
            if i == 7:
                wait(lambda: len(scores()) == 8)
                before = scores()
                assert count() == 4 and gaps().count("M") == 3, gaps()
                assert len(searches) == 4, searches
                print("4/8 positions, 3 dashed gaps", flush=True)
        wait(lambda: js("document.body.innerText.includes('停止补评')"))
        wait(lambda: count() == 9 and not gaps())
        wait(lambda: len(scores()) == 9 and all(n.get('score') for n in scores()))
        after = scores()
        assert all(after[i]['score'] == before[i]['score'] for i in range(0,8,2))
        assert dropped and len(searches) == 10, searches
        print("9/9 positions, 5 missing scores filled with 1 retry, previous scores unchanged", flush=True)
        w.run_js("""[...document.querySelectorAll('button')].find(el => el.innerText.trim() === '全局复盘').click()""")
        wait(lambda: len(searches) == 19 and not js("document.body.innerText.includes('停止复盘')"))
        print("Manual review searched all 9 positions", flush=True)
        # Feed independent recognizer frames without controlling a real game window.
        start_board = "....k...." ".R......." "..R......" "........p" "....P...." + "." * 36 + "....K...."

        def frame():
            data = dict(layout=[[".?KABNRCPkabnrcp".index(c), .997, 0, .001] for c in cells],
                        grid=[60,60,800,900], source=[0,0,920,1020],
                        points=[[60+i%9*100,60+i//9*100] for i in range(90)])
            for _ in range(4):
                w.run_js("window.onScanBoxes(" + json.dumps(data) + ")")
                time.sleep(.11)

        def live_game(session):
            cells[:] = start_board
            w.run_js("window.onScanStatus({state:'live',label:'test',session:%d})" % session)
            frame()
            w.run_js("""[...document.querySelectorAll('.tabs button')].find(el => el.innerText.trim() === '复盘').click()""")
            for start, end in [(20,18), (35,44), (18,0)]:
                cells[end], cells[start] = cells[start], '.'
                frame()
            wait(lambda: js("document.body.innerText.includes('将死')"))

        cells = []
        live_game(1)
        w.run_js("window.onScanBoxes({error:'结算页',covered:true})")
        wait(lambda: count() == 4 and not gaps())
        assert js("document.querySelector('.chart path[stroke-width=\"2.3\"]').getAttribute('d')").count("L") == 3
        print("Live checkmate: 4/4 positions, 3 solid segments", flush=True)
        # A forced mate can finish instantly. Delay replies to exercise cancellation.
        def slow_reply(name, data):
            if data.get('text', '').startswith('bestmove '):
                time.sleep(.6)
            emit(name, data)
        host.engine.emit = slow_reply
        live_game(2)
        wait(lambda: js("document.body.innerText.includes('停止补评')"))
        w.run_js("""[...document.querySelectorAll('button')].find(el => el.innerText.includes('停止补评')).click()""")
        time.sleep(.2)
        stopped = len(searches)
        time.sleep(1)
        assert len(searches) == stopped and count() < 4
        print("Stopped auto review while following", flush=True)
        live_game(3)
        wait(lambda: js("document.body.innerText.includes('停止补评')"))
        cells[:] = "rnbakabnr........." + ".c.....c." + "p.p.p.p.p" + "."*18 + "P.P.P.P.P.C.....C..........RNBAKABNR"
        frame()
        frame()
        wait(lambda: js("document.body.innerText.includes('/ 1 个局面已分析')"))
        time.sleep(1)
        assert count() <= 1 and not js("document.body.innerText.includes('停止补评')")
        print("New game cancelled old review", flush=True)
        check.passed = True
    finally:
        w.destroy()


if __name__ == '__main__':
    if len(sys.argv) > 1:
        app.PAGE = Path(sys.argv[1]).resolve(strict=True).as_uri()
        app.VENDOR = Path(sys.argv[1]).resolve().parents[1]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as path:
        app.HOME = Path(path)
        app.Samples = lambda: __import__('samples').Samples(app.HOME)
        app.main(check)
    assert getattr(check, 'passed', False)
