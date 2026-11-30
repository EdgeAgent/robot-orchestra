"""Jarvis CLI.

    jarvis ears-test <wav> [--model tiny]   the ears bake-off, one file
    jarvis say <words...>                   one text turn through the brain
    jarvis schedule list                    what's booked
    jarvis gate list                        what's waiting at the gate
    jarvis serve [--host --port]            phone-client server
    jarvis demo                             full loop with fake ears/mouth
    jarvis setup [--check]                  first-run setup: models,
                                            wake word, audio devices
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .app_paths import app_home
from .brain import Brain
from .config import JarvisConfig
from .ears import FakeEars, ears_test
from .gate import Gate
from .memory_adapter import open_memory
from .mouth import FakeMouth
from .scheduler import ScheduleBook
from .loop import VoiceLoop


def _brain(config: JarvisConfig) -> Brain:
    base = app_home()
    memory = open_memory(base / config.memory_path)
    return Brain(memory=memory, gate=Gate(),
                 schedule_book=ScheduleBook(base / config.schedule_path))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="jarvis")
    parser.add_argument("--config", default=None)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("ears-test")
    p.add_argument("wav")
    p.add_argument("--model", default="tiny")

    p = sub.add_parser("say")
    p.add_argument("words", nargs="+")

    sub.add_parser("schedule").add_subparsers(dest="sub").add_parser("list")
    sub.add_parser("gate").add_subparsers(dest="sub").add_parser("list")

    p = sub.add_parser("serve")
    p.add_argument("--host", default=None)
    p.add_argument("--port", type=int, default=None)

    sub.add_parser("demo")

    p = sub.add_parser("setup")
    p.add_argument("--check", action="store_true",
                   help="report model/device status without downloading")
    p.add_argument("--models-dir", default=None)

    args = parser.parse_args(argv)
    config = JarvisConfig.load(args.config)

    if args.cmd == "ears-test":
        results = ears_test(args.wav, model=args.model)
        print(json.dumps(results, indent=2))
        return 0

    if args.cmd == "setup":
        from .setup_models import run_setup
        report = run_setup(models_dir=args.models_dir,
                           check_only=args.check)
        for line in report.lines():
            print(line)
        return 0 if report.ready else 1

    brain = _brain(config)

    if args.cmd == "say":
        reply = brain.handle(" ".join(args.words))
        print(reply.speech)
        return 0

    if args.cmd == "schedule":
        for item in brain.schedule_book.upcoming():
            print(f"{item['when']}  {item['kind']:8}  {item['title']}"
                  f"{'  (' + item['recurrence'] + ')' if item['recurrence'] else ''}")
        return 0

    if args.cmd == "gate":
        pending = brain.gate.pending()
        if not pending:
            print("Gate is clear — nothing waiting on Kevin.")
        for action in pending:
            print(f"{action['id']}  [{action['kind']}]  {action['title']}")
        return 0

    if args.cmd == "serve":
        from .server import serve
        host = args.host or config.server_host
        port = args.port or config.server_port
        server = serve(brain, brain.gate, host, port)
        print(f"Jarvis phone-client server on http://{host}:{port} "
              "(POST /say, GET /gate, POST /gate/approve)")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        return 0

    if args.cmd == "demo":
        ears = FakeEars("jarvis, remind me tomorrow at 9 am to call Nolan")
        mouth = FakeMouth()
        loop = VoiceLoop(ears, mouth, brain, config)
        reply = loop.run_once("demo.wav", require_wake_word=True)
        print("Heard ->", ears.text)
        print("Jarvis ->", reply.speech if reply else "(no reply)")
        reply2 = loop.handle_text("yes")
        print("Jarvis ->", reply2.speech)
        print("Orb while speaking:", loop.orb_frame().mode)
        return 0

    return 2


if __name__ == "__main__":
    sys.exit(main())
