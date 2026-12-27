# OPERATOR · CAGGY BIRD 自动游玩脚本

[简体中文](README.md) | [English](README.en.md)

面向 Windows Steam 版 OPERATOR 内置小游戏 **CAGGY BIRD** 的无限自动游玩脚本。通过 Frida 在游戏进程内读取状态，在合适的时机调用游戏自己的点击处理函数让鸟扑翼；撞柱或落地后会按正常流程自动重开，直到你手动停止或退出游戏。

![游戏内 1000 分结算画面](docs/screenshot.jpg)

## 功能

- **无限循环**：没有目标分数、没有时限；最高分打到多少都会继续玩。
- **正常流程**：只通过游戏自己的 `CaggyGame.FieldPress()` 开局、扑翼、重开；不写分数、进度、物理数据或存档文件。
- **持续运行**：死亡后自动重开；运行中关闭再打开 CAGGY BIRD 也能重新接管。
- **日志**：中文进度输出，JSONL 遥测保存在 `recon/endless-play.jsonl`。

## 环境要求

- Windows x64，已安装并运行 Steam 版 OPERATOR。
- 支持 **OPERATOR 0.10.0.4593** 与 **OPERATOR 0.10.0.4595**（2026-12-27 更新）/ Unity 6000.7.1f1（IL2CPP metadata v112）。启动器会按 `GameAssembly.dll` 实际大小自动选择对应版本的方法地址；不支持的版本会提示并退出。
- Python 3.12 x64；依赖固定为 `frida==16.7.19`（见 `requirements.txt`）。

本仓库不包含游戏本体、游戏资源、工具、个人存档或日志。

## 使用方法

1. 启动 OPERATOR，进入 **LONE WOLF**，打开 ATAK 手机（默认按键 `M`），点开 **CAGGY BIRD**，停在标题或结算界面。
2. 在项目目录打开 PowerShell，安装依赖：

   ```powershell
   py -3.12 -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   ```

3. 启动自动游玩：

   ```powershell
   .\run_caggy.cmd
   ```

脚本会立即开始循环：开局 → 扑翼 → 结算 → 自动重开。**按 `Ctrl+C` 停止**并卸载注入代码；关闭终端或退出游戏也会停止。

可选参数：

```powershell
.\run_caggy.cmd --verbose
.\.venv\Scripts\python.exe .\scripts\play_caggy.py --help
```

## 实测

- 200 分：最高军衔 **Level 20 · General**，全部 20 个皮肤解锁。
- 1000 分：单局连续通过，零死亡，游戏内约 1433.9 秒、8307 次扑翼；解锁 `ACHIEVEMENT_CAGGYBIRD` 与 `ACHIEVEMENT_CAGGYBIRDPRO`。
- 默认无限模式在最高分已经是 1000 时仍会重新开局并继续计分。
- 2026-12-27 游戏更新到 `0.10.0.4595` 后：`CaggyGame` / `CaggySim` 的逻辑与字段布局未变，只有编译后的方法地址变化；v1.0.1 已加入新版本配置，并在新版实机验证可自动开局、持续扑翼计分（最高分仍为 1000）。

## 工作方式与边界

`scripts/play_caggy.py` 用 Frida 把 `scripts/caggy_autopilot.js` 注入正在运行的 OPERATOR：

- 从 `CaggyGame.Tick` 获取当前小游戏实例和存档进度。
- 在每个 `CaggySim.StepOnce`（120Hz 物理步）读取鸟的高度、速度、滚动位置和柱子位置，预测移动开口中心，低于瞄准阈值时调用 `CaggyGame.FieldPress()`。
- 为免游戏因鼠标离开手机而自动暂停，脚本每帧把 `OS.HasPointer` 置为 `true`，模拟指针停留在手机上；不修改其它游戏状态。
- 不修改任何游戏文件，不调用加分类或解锁类命令，不直接设置胜利状态。

脚本按所支持游戏版本的字段偏移和方法地址编写，仅用于本地单机、学习与自动化实验；请勿用于线上竞技或影响其他玩家。

## 文件

| 路径 | 说明 |
|---|---|
| `run_caggy.cmd` | 一键启动器 |
| `scripts/play_caggy.py` | 查找 OPERATOR、注入/卸载代理、等待直到手动停止 |
| `scripts/caggy_autopilot.js` | 游戏内无限自动游玩逻辑 |
| `requirements.txt` | Python 依赖（Frida 16.7.19） |
| `docs/screenshot.jpg` | 1000 分结算的游戏内截图 |
| `README.md` / `README.en.md` | 中文 / English documentation |

## 许可证

[MIT](LICENSE)
