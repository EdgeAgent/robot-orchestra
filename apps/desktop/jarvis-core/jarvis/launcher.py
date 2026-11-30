"""Desktop launcher — the Jarvis.exe entry point.

Behaviour:

- **With arguments**, it's the full Jarvis CLI, unchanged
  (``Jarvis.exe ears-test …``, ``Jarvis.exe say …``).
- **With no arguments** (a double-click), it's the desktop app:
  first-run setup checks/downloads the models, reports the audio
  devices, then starts the brain + phone-client server and stays
  running. That is the honest v1 desktop surface: the brain, gate,
  scheduler and server are real; live mic streaming wires up on
  Kevin's machine (the Nitro) where the audio hardware is — the VM
  this was built on has no microphone or speakers, and the launcher
  says so instead of pretending.

Either way, everything is local: models beside the exe, state beside
the exe, $0 running cost, fully offline after setup.
"""

from __future__ import annotations

import sys


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv:
        from .cli import main as cli_main
        return cli_main(argv)

    from .app_paths import app_home, state_dir
    from .cli import _brain
    from .config import JarvisConfig
    from .setup_models import run_setup

    print("Jarvis — local voice front-end to everything Pip does.")
    print(f"Home: {app_home()}")
    report = run_setup()
    for line in report.lines():
        print(line)
    state_dir().mkdir(parents=True, exist_ok=True)

    config = JarvisConfig.load(None)
    brain = _brain(config)
    from .server import serve
    server = serve(brain, brain.gate, config.server_host,
                   config.server_port)
    print(f"\nBrain + phone-client server running on "
          f"http://{config.server_host}:{config.server_port} "
          "(POST /say, GET /gate, POST /gate/approve).")
    print("Leave this window open; close it to stop Jarvis.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
