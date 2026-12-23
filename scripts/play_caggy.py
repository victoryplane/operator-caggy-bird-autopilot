"""Endless normal-play autopilot for CAGGY BIRD inside OPERATOR.

Prerequisites:
  * OPERATOR is running on Windows x64.
  * In the game you have opened the ATAK phone and the CAGGY BIRD app, so its
    title screen, result screen, or a run is visible on the phone.
  * Frida 16.7.19 is installed (the workspace .venv already has it).

The agent starts a run using the game's normal play-field handler, sends only
flap inputs through that same handler, and retries normally after every crash.
It has NO score target, NO saved-best no-op, and NO timeout. It keeps playing
until you stop the launcher with Ctrl+C (or close OPERATOR).
"""
import argparse
import ctypes
import json
import os
import sys
import threading
from ctypes import wintypes
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TMP = ROOT / "tmp"
TMP.mkdir(exist_ok=True)
# Frida 16 on this machine needs a user-writable temp directory for its helper.
os.environ["TEMP"] = str(TMP)
os.environ["TMP"] = str(TMP)
sys.stdout.reconfigure(encoding="utf-8")

import frida  # noqa: E402


def find_operator_pid():
    """Find the visible OPERATOR window's process (process enumeration may be restricted)."""
    user32 = ctypes.windll.user32
    found = []
    proc_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def callback(hwnd, _):
        buf = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(hwnd, buf, 256)
        if buf.value == "OPERATOR":
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value:
                found.append(int(pid.value))
        return True

    user32.EnumWindows(proc_type(callback), 0)
    if not found:
        raise SystemExit("没有找到 OPERATOR 的窗口。请先启动游戏并打开 CAGGY BIRD。")
    return found[0]


def main():
    parser = argparse.ArgumentParser(description="CAGGY BIRD endless normal-play autopilot")
    parser.add_argument("--pid", type=int, help="OPERATOR 进程 PID；默认按游戏窗口自动查找")
    parser.add_argument("--margin", type=float, default=14.0, help="高度控制参数：偏离瞄准点的扑翼阈值，默认 14")
    parser.add_argument("--bias", type=float, default=-2.0, help="高度控制参数：瞄准点偏移，默认 -2")
    parser.add_argument("--log", default=str(ROOT / "recon" / "endless-play.jsonl"), help="JSONL 日志路径")
    parser.add_argument("--verbose", action="store_true", help="同时打印每秒的高度遥测")
    args = parser.parse_args()

    pid = args.pid or find_operator_pid()
    agent_path = Path(__file__).with_name("caggy_autopilot.js")
    log_path = Path(args.log)
    log_path.parent.mkdir(parents=True, exist_ok=True)
    done = threading.Event()
    killed_by_user = {"flag": False}
    detached = {"flag": False}

    config = {"margin": args.margin, "aimBias": args.bias, "logEverySteps": 120}
    source = "const __CAGGY_CONFIG = " + json.dumps(config) + ";\n" + agent_path.read_text(encoding="utf-8")

    def on_message(message, data):
        if message.get("type") != "send":
            print("FRIDA_MESSAGE", json.dumps(message, ensure_ascii=False), flush=True)
            return
        p = message.get("payload")
        if not isinstance(p, dict):
            print(p, flush=True)
            return
        with log_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(p, ensure_ascii=False) + "\n")
        ev = p.get("event")
        if ev == "loaded":
            print("已加载无限模式注入脚本；等待 OPERATOR 中的 CAGGY BIRD 界面…（按 Ctrl+C 停止）", flush=True)
        elif ev == "attached":
            pr = p.get("progress") or {}
            kind = "重新连接" if p.get("reattached") else "连接"
            print(f"已{kind}到 CAGGY BIRD（无限模式）。当前历史最高 {pr.get('best', '?')}，从现在开始持续自动游玩；按 Ctrl+C 停止。", flush=True)
        elif ev == "attempt-start":
            print(f"开始第 {p['attempt']} 次尝试（本局种子 {p['seed']}）。", flush=True)
        elif ev == "attempt-adopted":
            print(f"接管一局正在进行的飞行（累计第 {p['attempt']} 次尝试）。", flush=True)
        elif ev == "score":
            pr = p.get("progress") or {}
            print(f"分数 {p['score']}  等级 {p['level']}  本局扑翼 {p['flaps']}  历史最高 {pr.get('best', '?')}", flush=True)
        elif ev == "run-ended":
            print(f"本局结束：分数 {p['score']}，等级 {p['level']}。脚本不会停，将按正常流程自动重开。", flush=True)
        elif ev == "retry":
            pr = p.get("progress") or {}
            print(f"结算完成，历史最高 {pr.get('best', '?')}；自动重新开局…", flush=True)
        elif ev == "error":
            print("AGENT_WARNING（脚本继续运行）", json.dumps(p, ensure_ascii=False), flush=True)
        elif ev == "progress":
            if args.verbose and p.get("state"):
                st, aim = p["state"], p.get("aim") or {}
                print(f"  t={st['time']:.2f}s score={st['score']} y={st['y']:.1f} vy={st['vy']:.1f} gate={aim.get('gateIndex')} amp={aim.get('amp', 0):.1f} dt={aim.get('secondsToCross', 0):.2f}s", flush=True)
        elif ev == "mode":
            pass
        else:
            print(json.dumps(p, ensure_ascii=False), flush=True)

    # Start a fresh log section for this invocation.
    log_path.write_text("", encoding="utf-8")
    session = frida.attach(pid)
    script = session.create_script(source)
    script.on("message", on_message)

    def on_detached(*event_args):
        detached["flag"] = True
        if not killed_by_user["flag"]:
            print("Frida 会话已断开（目标进程可能已退出）。", flush=True)
        done.set()

    session.on("detached", on_detached)
    try:
        script.load()
        # No timeout: wait until Ctrl+C or until the target process/session disappears.
        while not done.wait(0.5):
            pass
    except KeyboardInterrupt:
        killed_by_user["flag"] = True
        print("\n收到 Ctrl+C，正在停止无限模式并卸载注入脚本…", flush=True)
    finally:
        try:
            script.unload()
        except Exception:
            pass
        try:
            session.detach()
        except Exception:
            pass
    print(f"日志：{log_path}")
    if detached["flag"] and not killed_by_user["flag"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
