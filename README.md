# 手机听筒 · Phone Listener for Toneferry

把手机当作 Windows 电脑的**无线扬声器**：电脑装一个小程序 + 一个启动器，手机只需用浏览器打开一个网址，就能实时收听电脑正在播放的声音。

本项目是 [magicflower2/Toneferry](https://github.com/magicflower2/Toneferry) 的上层增强方案：

- **Toneferry** 负责抓取 Windows 系统音频（WASAPI Loopback）并通过 WebSocket 推流体数据；
- **本项目** 提供一个 Windows 启动器（WinForms 小窗口）和**自研的低延迟手机播放页 + 本地 Node 服务**，解决原版缓冲越积越高（约 0.4 s）、只有单端口、没有开关控制等问题。

![界面截图](docs/screenshot.png)

---

## 功能特性

| 特性 | 说明 |
|---|---|
| 一键启停 | 桌面只有一个「手机听筒」图标：双击弹出小窗口，显示运行状态、访问网址和二维码；**关窗口 = 停止全部服务**，不留后台进程 |
| 低延迟缓冲 | 默认目标缓冲 **20 ms**（可调 35 / 50 / 80 / 120 / 200 ms），自适应环形缓冲：积压时线性插值轻微加速（±0.4%）吸收时钟漂移，严重积压（>4× 目标）时硬丢帧 |
| 双端同步调参 | 电脑窗口的「目标缓冲」下拉框与手机页面下拉框读写同一个 `/api/config`，任意一端修改另一端 1.5 s 内同步 |
| 单端口 | 手机只需访问 **3089**：页面、配置 API、音频 WebSocket（`/audio`）全部同源；3089 反向代理到 Toneferry 的内部端口 30880，原版 3088 不再使用 |
| 无黑窗 | 通过 `wscript.exe → launch.vbs` 静默启动；不弹出 PowerShell 控制台，也不再自动打开电脑浏览器（`TONEFERRY_NO_BROWSER=1`） |
| 兼容非 HTTPS | 浏览器只在安全上下文（HTTPS / localhost）提供 AudioWorklet；通过局域网 `http://192.168.x.x:3089` 访问时页面自动回退到 **ScriptProcessor** 实现相同的自适应缓冲逻辑 |
| 状态可视 | 页面实时显示：当前缓冲（ms）、采样率/声道、欠载次数、丢弃帧数、电平条；窗口显示 `● 运行中` |
| 稳定性 | 单实例（重复双击只激活已有窗口）；服务掉线 1 秒内自动拉起；页面断线 2 秒自动重连；防息屏（Wake Lock） |
| 可选二维码 | 有 Python + qrcode + Pillow 时自动生成二维码，手机扫一下即可 |

## 目录结构

```
Toneferry/
├─ Toneferry.exe        # 上游音频采集/推流程序（v0.0.2，原样附带）
├─ toneferry-icon.ico   # 快捷方式/窗口图标（上游图标去白角）
├─ gui.ps1              # Windows 启动器（PowerShell + WinForms）
├─ launch.vbs           # 无控制台启动 gui.ps1（wscript）
├─ ll/
│  ├─ server.js         # 静态页 + /api/config + WebSocket 反向代理（3089 → 30880）
│  ├─ player.html       # 手机播放页（AudioWorklet + ScriptProcessor 双引擎）
│  └─ makeqr.py         # 生成二维码 PNG（可选）
├─ tools/
│  └─ make-icon.py      # 从上游 icon.ico 生成四角透明的本地图标（可选）
├─ docs/screenshot.png
├─ README.md
└─ LICENSE
```

> 开箱即用：仓库已附带上游 **Toneferry.exe v0.0.2**（原样未修改）与由上游图标生成的 `toneferry-icon.ico`；`qr.png`、日志等运行期文件不入库。

## 环境要求

- Windows 10 / 11
- **Node.js ≥ 22**（`server.js` 使用 Node 内置的全局 `WebSocket` 客户端；开发测试用 v24.5.0）
- 上游音频核心 **[Toneferry.exe v0.0.2](https://github.com/magicflower2/Toneferry/releases)** —— 仓库已附带，无需另外下载
- 可选：Python 3 + `qrcode` + `Pillow`（二维码）、`numpy`（图标脚本）

## 安装与使用

1. 克隆或下载本仓库（ZIP 约 60 MB，已含 `Toneferry.exe`），解压到任意目录，例如 `F:\Tools\Toneferry`
2. 确认根目录下有 `Toneferry.exe`（仓库自带 v0.0.2，无需另下）
3. 安装 Node.js 22 及以上
4. （可选）二维码：`pip install qrcode pillow`
5. （可选）重新生成图标：`pip install pillow numpy`，再 `python tools/make-icon.py`（仓库已附带 `toneferry-icon.ico`，可跳过）
6. 创建桌面快捷方式（或直接双击 `launch.vbs`）：
   - 目标：`wscript.exe`
   - 参数：`"<你的目录>\launch.vbs"`
   - 图标：选择 `toneferry-icon.ico`
7. 双击快捷方式 → 弹出「手机听筒」窗口，显示 **● 运行中**、网址 `http://<局域网IP>:3089/` 与二维码
8. 手机连**同一个 Wi-Fi**，扫码或输入网址 → 点「开始收听」→ 电脑照常播放，手机出声

> 电脑系统音量滑块控制整条输出链路的电平，因此也控制手机响度；若还想让电脑本地保持安静，把 Windows 默认播放设备切到虚拟声卡（如 VB-Audio Cable / Steam Streaming Speakers）即可。

### 停止 / 重启

- 关闭窗口（右上角 × 或「关闭并停止」按钮）→ Toneferry 与 Node 服务一并结束，**无需任务管理器**
- 再次双击快捷方式即可重新启动（约 1 秒就绪）
- 开机后不会自启，需要时手动双击

## 端口说明

| 端口 | 用途 | 说明 |
|---|---|---|
| **3089** | 手机入口：`/`（播放页）、`/api/config`、`/audio`（WebSocket） | 需在局域网可达（专用网络防火墙放行即可） |
| 30880 | Toneferry 内部 HTTP + 音频 WebSocket | 由启动器通过 `PORT` 环境变量指定；只被本机的 3089 代理访问 |

原版默认的 3088 端口已不再使用。

## `/api/config` 接口

```http
GET /api/config
→ {"targetMs":20}

POST /api/config
Content-Type: application/json
{"targetMs":50}
→ {"targetMs":50}        # 取值范围 10–500
```

## 工作原理（简述）

- **采集**：Toneferry 用 WASAPI Loopback 抓取当前默认输出设备的声音，编码为 48 kHz / 双声道 float32 PCM，按 10 ms 小块经 WebSocket 发出。
- **代理**：`ll/server.js` 在 3089 上提供页面与接口，并把 `/audio` 的 WebSocket 双向转发到 `127.0.0.1:30880/audio`（自实现的最小 WS 帧代理，无第三方依赖）。
- **播放**：`ll/player.html` 收到 PCM 块后写入环形缓冲（2 s 容量）。播放引擎每个渲染周期比较当前缓冲与目标：
  - 缓冲偏多 → 读指针步进 >1（最多 +0.4%，线性插值重采样），平滑消耗积压；
  - 缓冲偏少 → 补静音并计入欠载；
  - 缓冲 > 4× 目标 → 直接丢弃多余帧，防止延迟失控。
- **双引擎**：安全上下文用 AudioWorklet（独立音频线程，延迟最低）；否则自动改用 ScriptProcessor(512)，逻辑相同。

## 排错

| 现象 | 处理 |
|---|---|
| 手机听不到声音 | 确认窗口显示「运行中」；电脑默认输出设备正确、系统音量不为 0；手机页面点过「开始收听」；可先试原版 `http://<IP>:30880/` 看 Toneferry 本身是否正常 |
| 声音卡顿 / 有噼啪声 | 把目标缓冲调大一档（35→50→80→200 ms）；页面看「欠载次数」是否增长 |
| 延迟偏大 | 确认目标缓冲是 20 ms；手机离路由器近些、优先 5 GHz |
| 页面显示 ScriptProcessor 兼容模式 | 正常现象：局域网 HTTP 非安全上下文，无法使用 AudioWorklet |
| 二维码不显示 | 未安装 Python 或缺少 `qrcode` 库；不影响使用，直接输网址即可 |
| 只听到部分/没声音但显示运行中 | 检查是不是电脑耳机还插着：声音同时送去了耳机与手机，两者音量由同一个系统音量控制 |

## 致谢与声明

- 音频采集核心来自 [magicflower2/Toneferry](https://github.com/magicflower2/Toneferry)。为方便直接使用，仓库内附带了上游 v0.0.2 的 `Toneferry.exe`（原样未修改）以及由其 `public/icon.ico` 去除圆角白底后生成的 `toneferry-icon.ico`；相关版权归原作者所有。截至收录时上游仓库未声明开源许可证，若原作者认为不宜再分发，请提出，我们会立即移除。
- `tools/make-icon.py` 会在本地重新下载上游图标并生成透明圆角版本，可用于更新图标。
- 本项目仅适用于个人在可信局域网内使用，请勿将端口暴露到公网。

## 许可证

本仓库自有代码以 [MIT License](LICENSE) 发布。
