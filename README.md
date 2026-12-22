# 手机听筒 · Phone Listener for Toneferry

把手机当作 Windows 电脑的**无线扬声器**：电脑上运行一个小程序，手机用浏览器打开一个网址（或扫二维码），就能实时收听电脑正在播放的声音。

本项目是 [magicflower2/Toneferry](https://github.com/magicflower2/Toneferry) 的上层增强方案：

- **Toneferry** 负责抓取 Windows 系统音频（WASAPI Loopback）并通过 WebSocket 推送 PCM 数据；
- **本项目** 提供 Windows 启动器（WinForms 小窗口）与**自研的低延迟手机播放页 + 本地 Node 服务**，解决原版缓冲越积越高（约 0.4 s）、只有单端口裸奔、没有开关控制等问题。

![界面截图](docs/screenshot.png)

---

## 两种用法

| 方式 | 适合谁 | 说明 |
|---|---|---|
| **单文件安装包（推荐）** | 只想直接用 | 下载 `PhoneListener-Setup-1.1.0.exe`（见 [Releases](https://github.com/3088302316/toneferry-phone-listener/releases)），双击 → 点「开始安装」→「完成并启动」。**无需另装 Node.js 或 Python**，全部依赖已打进安装包 |
| 源码运行 | 想看代码 / 改代码 | 克隆仓库，安装 Node.js 22+ 后直接运行 `launch.vbs`（仓库里已附带 `Toneferry.exe`） |

## 功能特性

| 特性 | 说明 |
|---|---|
| 一键启停 | 桌面只有一个「手机听筒」图标：双击弹出小窗口，显示运行状态、访问网址和二维码；**关窗口 = 停止全部服务**，不留后台进程 |
| 低延迟缓冲 | 默认目标缓冲 **20 ms**（可调 35 / 50 / 80 / 120 / 200 ms），自适应环形缓冲：积压时用线性插值轻微加速（±0.4%）吸收时钟漂移，严重积压（>4× 目标）时硬丢帧 |
| 双端同步调参 | 电脑窗口的「目标缓冲」下拉框与手机页面下拉框读写同一个 `/api/config`，任意一端修改另一端 1.5 s 内同步 |
| 单端口 | 手机只需访问 **3089**（**HTTPS**）：页面、配置 API、二维码、放音 WebSocket（`/audio`）、麦克风 WebSocket（`/mic`）全部同源；3089 反向代理放音到 Toneferry 内部端口 30880，原版 3088 不再使用。自签证书由启动器首次运行时自动生成，手机第一次打开需点一次「高级 → 继续前往」 |
| 无黑窗 | 通过 `wscript.exe → launch.vbs` 静默启动；不弹出 PowerShell 控制台，也不自动打开电脑浏览器（`TONEFERRY_NO_BROWSER=1`） |
| 内置二维码 | 由 Node 服务实时生成 PNG（`/api/qr.png`），**不依赖 Python**；手机扫一下即可打开页面 |
| 兼容非 HTTPS | 浏览器只在安全上下文（HTTPS / localhost）提供 AudioWorklet 与麦克风；3089 默认就是 HTTPS，所以两者都可用。若页面被以非 HTTPS 方式打开（旧配置），放音仍会自动回退到 **ScriptProcessor**，但麦克风不可用 |
| 状态可视 | 页面实时显示：当前缓冲（ms）、采样率/声道、欠载次数、丢弃帧数、电平条；窗口显示 `● 运行中` |
| 手机麦克风（v1.1） | 同一个页面点「🎤 开始使用手机麦克风」：手机采集麦克风 → 48 kHz / 16-bit 单声道 PCM 经 `wss://…/mic` 回传 → `audiosink.exe` 实时播放到虚拟声卡（VB-Cable 的 `CABLE Input`）→ 会议软件里把麦克风选成 `CABLE Output` 即可。麦克风必须 HTTPS，所以 3089 已整体切到 HTTPS |
| 防锁屏掉线 | 点击「开始收听」后页面自动申请屏幕常亮：安全上下文用 Wake Lock API；局域网 HTTP 下 Wake Lock 不可用时，用内置 NoSleep.js（循环静音微视频）阻止手机自动锁屏，避免锁屏后页面被挂起断流 |
| 稳定性 | 单实例（重复双击只激活已有窗口）；服务掉线 1 秒内自动拉起；页面断线 2 秒自动重连 |
| 规范卸载 | 控制面板「应用和功能」里可卸载：停服务 → 删快捷方式 → 删安装目录 |

## 目录结构

```
Toneferry/
├─ Toneferry.exe        # 上游音频采集/推流程序（v0.0.2，原样附带）
├─ toneferry-icon.ico   # 快捷方式/窗口图标（由上游图标去白角生成）
├─ gui.ps1              # Windows 启动器（PowerShell + WinForms）
├─ launch.vbs           # 无控制台启动 gui.ps1（wscript）
├─ uninstall.ps1        # 卸载脚本
├─ ll/
│  ├─ server.js         # HTTPS 3089：静态页 + /api/config + /api/qr.png + /audio 反代（→30880）+ /mic
│  ├─ player.html       # 手机页：放音（AudioWorklet + ScriptProcessor）+ 麦克风采集
│  ├─ audiosink.cs      # 麦克风播放助手源码（winmm waveOut，把 PCM 写到指定播放设备）
│  ├─ audiosink.exe     # 上面源码编译产物（构建时生成，不入库）
│  ├─ cert/             # 自签证书 phonelistener.pfx（首次运行自动生成，不入库）
│  ├─ qrcode.js         # 二维码编码库（qrcode-generator, MIT）
│  └─ NoSleep.min.js    # 屏幕常亮兜底（NoSleep.js v0.12.0, MIT）
├─ installer/
│  ├─ installer.cs      # 单文件安装器源码（C# WinForms）
│  └─ build.ps1         # 一键重新打包构建脚本
├─ tools/make-icon.py   # 从上游 icon.ico 重新生成透明圆角图标（可选，开发用）
├─ docs/screenshot.png
├─ LICENSE              # MIT（本项目代码）
├─ LICENSE-node.txt     # Node.js 的 MIT 许可与第三方声明（安装包内置 node.exe v24.5.0）
├─ README.md
└─ .gitignore
```

## 方式一：单文件安装包

1. 到 [Releases](https://github.com/3088302316/toneferry-phone-listener/releases) 下载 `PhoneListener-Setup-1.1.0.exe`（约 54 MB）
2. 双击运行 → 选择安装目录（默认 `%LOCALAPPDATA%\Programs\ToneferryPhoneListener`，无需管理员权限）→ 点「开始安装」
3. 安装完成会创建：
   - 桌面快捷方式 **手机听筒**、开始菜单快捷方式 **手机听筒**
   - 控制面板卸载项 **手机听筒**（`HKCU\...\Uninstall\ToneferryPhoneListener`）
4. 点「完成并启动」→ 小窗口出现并显示 **● 运行中**、网址、二维码
5. 手机连**同一个 Wi-Fi**，扫窗口里的二维码或用浏览器打开 `https://<电脑局域网IP>:3089/`。第一次会提示「连接不是私密连接」（自签证书），点「高级 → 继续前往」即可；进入后点「开始收听」听电脑声音，点「🎤 开始使用手机麦克风」把手机当麦克风（见下文）

安装包静默参数（高级）：`--silent`、`--dir=<目录>`、`--no-launch`、`--no-shortcut`、`--no-registry`

安装器会解压以下文件到安装目录：`Toneferry.exe`、`node.exe`（Node.js v24.5.0）、`gui.ps1`、`launch.vbs`、`uninstall.ps1`、`ll/*`、`toneferry-icon.ico`、README 与许可文件。

## 方式二：从源码运行

1. 克隆本仓库，解压到任意目录，例如 `F:\Tools\Toneferry`
2. 安装 **Node.js ≥ 22**（`server.js` 用到 Node 内置的全局 `WebSocket` 客户端）
3. 直接双击 `launch.vbs`（或自建快捷方式：目标 `wscript.exe "…\launch.vbs"`，图标 `toneferry-icon.ico`）
4. 窗口出现后按上面第 5 步操作手机

> `gui.ps1` 优先使用同目录下的 `node.exe`，没有才去找系统 PATH 里的 node。

## 停止 / 重启 / 卸载

- 关闭窗口（右上角 × 或「关闭并停止」按钮）→ Toneferry 与 Node 服务一并结束，**无需任务管理器**
- 再次双击「手机听筒」即可重新启动（约 1 秒就绪）；开机不会自启
- 卸载：设置 → 应用 → 已安装的应用 → **手机听筒** → 卸载；或运行安装目录里的 `uninstall.ps1`

## 手机麦克风（v1.1 新增）

同一个页面、同一个端口，点「🎤 开始使用手机麦克风」后，手机变成电脑的麦克风，会议软件（腾讯会议、Zoom、微信语音、录音机……）都能用。

### 一次性准备：安装 VB-Cable（虚拟声卡）

浏览器里的网页不能直接创造录音设备，需要电脑上有一个“虚拟声卡”来接收手机回传的声音：

1. 下载 VB-Cable（免费，donationware）：<https://vb-audio.com/Cable/> → `VBCABLE_Driver_Pack45.zip`，解压后右键 `VBCABLE_Setup_x64.exe` →「以管理员身份运行」→ Install Driver，然后**重启电脑**
2. 重启后系统会多出：
   - 播放设备 `CABLE Input (VB-Audio Virtual Cable)`
   - 录音设备 `CABLE Output (VB-Audio Virtual Cable)`
3. 本程序会把手机声音写进 `CABLE Input`；你在会议软件里把**麦克风**选成 `CABLE Output` 即可。
   （本程序不打包 VB-Cable 驱动——其许可不允许二次分发，请自行到官网安装。）

### 使用

1. 手机打开 `https://<IP>:3089/`（接受证书提示）
2. 点「🎤 开始使用手机麦克风」→ 浏览器请求麦克风权限 → 允许
3. 页面状态变成「麦克风工作中 → 电脑虚拟声卡（CABLE Input）」，对着手机说话，电平条会跳动
4. 电脑端会议软件把输入设备选 `CABLE Output (VB-Audio Virtual Cable)`；声音走的是 48 kHz、16-bit 单声道，带浏览器回声消除/降噪/AGC
5. 点「停止麦克风」释放麦克风

> ⚠ 回声：手机还在外放电脑声音时开麦，麦克风会把扬声器的声音收回电脑形成回环啸叫。说话前先点上面的「停止」关掉放音，或戴上耳机；只有需要“电脑本地也能听到”时，才在 Windows 声音设置里给 `CABLE Output` 勾选“侦听此设备”。
> 延迟约 100–200 ms，语音会议足够；对实时性要求极高的唱歌/乐器监听不适用。

## 端口说明

| 端口 | 用途 | 说明 |
|---|---|---|
| **3089**（HTTPS） | 手机入口：`/`（播放页）、`/api/config`、`/api/qr.png`、`/audio`（放音 WebSocket）、`/mic`（麦克风 WebSocket） | 需在局域网可达（专用网络防火墙放行即可）；自签证书在 `ll/cert/`，首次运行时由启动器自动生成 |
| 30880 | Toneferry 内部 HTTP + 音频 WebSocket | 由启动器通过 `PORT` 环境变量指定；只被本机的 3089 代理访问 |

原版默认的 3088 端口已不再使用。

## 接口

```http
GET  /api/config
→ {"targetMs":20}

POST /api/config
Content-Type: application/json
{"targetMs":50}
→ {"targetMs":50}        # 取值范围 10–500

GET  /api/qr.png?url=http%3A%2F%2F192.168.8.186%3A3089%2F
→ PNG（灰度二维码，170–200 px）
```

## 工作原理（简述）

- **采集**：Toneferry 用 WASAPI Loopback 抓取当前默认输出设备的声音，编码为 48 kHz / 双声道 float32 PCM，按 10 ms 小块经 WebSocket 发出。
- **代理**：`ll/server.js` 在 3089 上提供 HTTPS 页面与接口，并把 `/audio` 的 WebSocket 双向转发到 `127.0.0.1:30880/audio`（自实现的最小 WS 帧代理，零第三方依赖）。
- **麦克风**：手机端点「开始使用手机麦克风」→ `getUserMedia` 采集 → ScriptProcessor 取 1024 帧 → 转成 int16 小端单声道 48 kHz → 经 `wss://…/mic` 上行 → `server.js` 写入 `ll/audiosink.exe` 的 stdin → `audiosink.exe` 用 winmm `waveOut` 以 8×20 ms 缓冲播放到 `CABLE Input` → VB-Cable 把声音送到 `CABLE Output` 录音端点，供任意会议/录音软件当麦克风使用。
- **播放**：`ll/player.html` 收到 PCM 块后写入环形缓冲（2 s 容量）。播放引擎每个渲染周期比较当前缓冲与目标：
  - 缓冲偏多 → 读指针步进 >1（最多 +0.4%，线性插值重采样），平滑消耗积压；
  - 缓冲偏少 → 补静音并计入欠载；
  - 缓冲 > 4× 目标 → 直接丢弃多余帧，防止延迟失控。
- **双引擎**：安全上下文用 AudioWorklet（独立音频线程，延迟最低）；否则自动改用 ScriptProcessor(512)，逻辑相同。
- **二维码**：`qrcode.js` 生成模块矩阵 → `server.js` 自己编码成灰度 PNG（zlib 压缩 + CRC32），无需任何外部图形库。

## 排错

| 现象 | 处理 |
|---|---|
| 手机听不到声音 | 确认窗口显示「运行中」；电脑默认输出设备正确、系统音量不为 0；手机页面点过「开始收听」；可临时访问 `http://<IP>:30880/` 看 Toneferry 原版是否正常 |
| 声音卡顿 / 有噼啪声 | 把目标缓冲调大一档（35→50→80→200 ms）；页面看「欠载次数」是否增长 |
| 延迟偏大 | 确认目标缓冲是 20 ms；手机离路由器近些、优先 5 GHz |
| 页面显示 ScriptProcessor 兼容模式 | 正常现象：局域网 HTTP 非安全上下文，无法使用 AudioWorklet |
| 二维码空白 | 看窗口是否「运行中」；3089 服务未起来时不会出图，约 1 秒后自动重试 |
| 手机提示“连接不是私密连接” | 正常（自签证书）。点「高级 → 继续前往」。若浏览器拒绝，换 Chrome / Edge 或点地址栏“继续访问” |
| 点麦克风按钮提示“麦克风不可用” | 确认地址是 `https://` 开头；HTTP 页面浏览器不给麦克风 |
| 麦克风页提示“找不到虚拟音频设备 CABLE Input” | 没装 VB-Cable 或没重启；装好后在 Windows 声音设置里确认有 `CABLE Input` 播放设备 |
| 会议软件听不到麦克风声音 | 输入设备选 `CABLE Output (VB-Audio Virtual Cable)`；确认手机页面状态是“麦克风工作中”，电平条在跳；把 CABLE Output 属性里的音量调到 100 |
| 开麦后啸叫 / 回声 | 停掉手机端“放音”再说话；或在电脑“侦听此设备”与手机外放之间只留一路 |
| 只听到部分 / 电脑耳机同时响 | 电脑系统音量控制整条输出链路；想让电脑安静可把默认播放设备切到虚拟声卡（VB-Audio Cable、Steam Streaming Speakers 等） |

## 致谢与第三方声明

- [magicflower2/Toneferry](https://github.com/magicflower2/Toneferry)：音频采集核心。仓库内附带的 `Toneferry.exe` 为其 v0.0.2 原版二进制（未修改），`toneferry-icon.ico` 由其图标去除圆角白底后生成；版权归原作者所有。截至收录时上游未声明开源许可证，若原作者认为不宜再分发，请提出，我们会立即移除。
- [Node.js](https://nodejs.org/) v24.5.0：运行时（MIT 及第三方许可，全文见 `LICENSE-node.txt`），安装包内附带官方 `node.exe`，源码仓库不包含。
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase（MIT）：`ll/qrcode.js`。
- [NoSleep.js](https://github.com/richtr/NoSleep.js) v0.12.0 by Rich Tibbett（MIT）：`ll/NoSleep.min.js`，用于非 HTTPS 页面的防锁屏兜底。
- [VB-Cable](https://vb-audio.com/Cable/) by Vincent Burel（donationware）：虚拟声卡驱动，用于把手机麦克风变成电脑可选的录音设备。**不随本仓库分发**，需自行到官网下载安装。
- 本项目仅适用于个人在可信局域网内使用，请勿将端口暴露到公网。

## 许可证

本仓库自有代码以 [MIT License](LICENSE) 发布。
