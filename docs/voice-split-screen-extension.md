# Robot Orchestra — Voice + Split-Screen Extension

A paid add-on extension for Robot Orchestra, separate from the free core app.

**Price: $8.99 / month**

## What the extension adds

- Voice control for the floating robot head — talk, delegate by name, approval gate spoken back
- Click the robot head to listen, click again to stop, click to hear a reply again
- Multi-screen / split-screen sandbox — each agent in its own screen inside Orchestra's own desktop, watch it work live, pause / take over / stop per screen
- Right-click a page → Scan page to Brain, preview first, confirm to save

## What stays free in the core

The base Robot Orchestra desktop copilot — floating head, chat dock, Brain workspace, local Ollama, bounded browser scans — remains as in the core release.

## Status

Extension code is in the `voice-split-screen-extension` branch, in development, unreleased.
Latest released installer is still 0.6.0. The extension is 0.7.0 in development.

## Live proof still needed

On a Windows PC: build the site, run setup-wsl2-sandbox.ps1 as Administrator, Moonshine + Piper on 127.0.0.1:8766, load the unpacked extension, click the head, right-click scan, and film mic → delegate → live screen → approval gate.
