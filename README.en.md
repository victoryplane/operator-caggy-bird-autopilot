# OPERATOR · CAGGY BIRD Autopilot

[简体中文](README.md) | [English](README.en.md)

An endless autoplay script for **CAGGY BIRD**, the mini-game inside the Windows Steam version of OPERATOR. It uses Frida to read state inside the game process and calls the game's own click handler to make the bird flap at the right time. After hitting a pillar or landing, it restarts through the normal game flow and keeps playing until you stop it or exit the game.

![In-game 1000-point result screen](docs/screenshot.jpg)

## Features

- **Endless loop**: no target score and no time limit; it keeps playing no matter how high the best score gets.
- **Normal gameplay**: starting, flapping, and restarting all go through the game's own `CaggyGame.FieldPress()`. The script does not write scores, progress, physics data, or save files.
- **Stays running**: automatically restarts after a crash and can reattach if CAGGY BIRD is closed and reopened while the launcher is still running.
- **Logging**: console progress is in Chinese; JSONL telemetry is saved to `recon/endless-play.jsonl`.

## Requirements

- Windows x64 with the Steam version of OPERATOR installed and running.
- Supports **OPERATOR 0.10.0.4593** and **OPERATOR 0.10.0.4595** (the 2026-12-27 update) on Unity 6000.7.1f1 (IL2CPP metadata v112). The launcher checks the actual `GameAssembly.dll` size and selects the matching method-address profile; unsupported builds exit with a clear message.
- Python 3.12 x64. The dependency is pinned to `frida==16.7.19` (see `requirements.txt`).

This repository does not include the game, game assets, analysis tools, personal saves, or logs.

## Usage

1. Launch OPERATOR, enter **LONE WOLF**, open the ATAK phone (default key `M`), open **CAGGY BIRD**, and stay on its title or result screen.
2. Open PowerShell in the project directory and install the dependency:

   ```powershell
   py -3.12 -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   ```

3. Start the autopilot:

   ```powershell
   .\run_caggy.cmd
   ```

The script immediately starts looping: start run → flap → result → restart automatically. **Press `Ctrl+C` to stop** and unload the injected code. Closing the terminal or exiting the game also stops it.

Optional arguments:

```powershell
.\run_caggy.cmd --verbose
.\.venv\Scripts\python.exe .\scripts\play_caggy.py --help
```

## Tested results

- **200 points**: highest rank **Level 20 · General**, all 20 skins unlocked.
- **1000 points**: cleared in one continuous run with zero deaths, about 1433.9 seconds of game time and 8307 flaps; unlocked `ACHIEVEMENT_CAGGYBIRD` and `ACHIEVEMENT_CAGGYBIRDPRO`.
- The default endless mode still starts a new run and keeps scoring when the existing best is already 1000.
- **2026-12-27 update to `0.10.0.4595`**: the `CaggyGame` / `CaggySim` logic and field layout are unchanged; compiled method addresses moved. v1.0.1 adds the new version profile and was verified live on the updated game to start a run and keep flapping and scoring (best score remained 1000).

## How it works and scope

`scripts/play_caggy.py` uses Frida to inject `scripts/caggy_autopilot.js` into the running OPERATOR process:

- It obtains the active mini-game instance and saved progress from `CaggyGame.Tick`.
- On every `CaggySim.StepOnce` (120 Hz physics step), it reads the bird's height, velocity, scroll position, and gate positions, predicts the center of a moving opening, and calls `CaggyGame.FieldPress()` when the bird falls below the aiming threshold.
- To keep the game from auto-pausing when the mouse leaves the phone, the script sets `OS.HasPointer` to `true` each frame, simulating a cursor resting on the phone. It does not modify any other game state.
- It does not modify any game files, call score or unlock commands, or directly set a victory state.

The field offsets and method addresses are specific to the supported game versions. The script is intended for local single-player use, learning, and automation experiments; do not use it in competitive online play or in ways that affect other players.

## Files

| Path | Purpose |
|---|---|
| `run_caggy.cmd` | One-command Windows launcher |
| `scripts/play_caggy.py` | Finds OPERATOR, injects/unloads the agent, and waits until stopped manually |
| `scripts/caggy_autopilot.js` | Endless in-game autopilot logic |
| `requirements.txt` | Python dependency (Frida 16.7.19) |
| `docs/screenshot.jpg` | In-game screenshot of the 1000-point result |
| `README.md` / `README.en.md` | Chinese / English documentation |

## License

[MIT](LICENSE)
