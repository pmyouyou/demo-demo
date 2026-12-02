# SmartPets

桌面健康宠物，独立实现、独立仓库、独立版本线。
当前版本以仓库最新标签为准，Windows / macOS 双平台。

两个常驻桌面的独立窗口：一只透明浮窗里的小宠物，和一块压在它下面、写着「步数 / 睡眠 / 心率 / 站立」的指标卡片。
它不催你、不弹通知轰炸，只是把状态画出来：困了就趴下，走够了就溜达，久坐就提醒你起来。

## 现在有什么

- **宠物浮窗**：340×340 透明置顶无边框窗口，只有宠物本体。整只宠物都能拖，单击弹出设置。
- **指标卡片**：360 宽的独立透明浮卡，圆角 + 柔和投影，高度跟着指标内容走（空态 ~99，开满 9 项 ~208）；
  卡片贴在屏幕右下角，指标变多时卡片以底边为锚往上长，宠物跟着让位，整组始终留在工作区内。
  列数按开启的项数自适应（9 项排 3 列刚好满格），可单独拖动，拖远后自己慢慢滑回宠物脚下。
- **角色本体**：十二生肖主题，当前兔、狗、鼠有配套素材，其余生肖先用站姿；
  待机 / 睡觉 / 玩毛线 / 露肚皮用整图姿势，走动用分层骨骼（耳朵、尾巴、头部会动），
  奔跑与跳跃用专门的冲刺姿势图。视线会跟着指标卡片的方向偏移。
  **腿不做关节旋转**：这套图的腿和身体是同一层画的，切开后转动一定会把硬边甩到轮廓外，
  所以腿层零摆角、原样贴回切口，律动交给整体起伏与耳朵尾巴。
- **行为机**：按时间和当天健康数据自己决定干什么（夜里睡、睡不够打盹、走够了溜达）。
- **指标**：`步数 · 睡眠 · 心率 · 站立 · 千卡 · 锻炼 · HRV · 血氧 · 压力`，由手机端推送到本机接收端，不联网。
- **提醒**：按久坐 / 喝水 / 专注三类弱信号打分，过频控后才冒气泡；支持静默闪烁、气泡、气泡+轻提示音三档，点「喝过了」可重置喝水计时。
- **模块**：指标卡下方挂可开关的功能卡，内置健康指标、今日待办、今日额度、提醒记录四块，按配置顺序排布。
- **设置窗**：四套预设 + 维度开关 + 模块开关/排序，配置写在本地文件。
- **托盘**：显示宠物、隐藏宠物、退出。设置窗从宠物单击或指标卡齿轮打开。

## 数据怎么来（隐私边界）

宠物自己不采集任何数据，只从一个**本地**接收端读快照：

```
POST http://127.0.0.1:17878/snapshot   →  204 No Content
```

- 只监听 `127.0.0.1`，不对外暴露端口；拒绝外部 `Origin`，最多 8 个并发连接；
- 设置里填了「接收端令牌」后，手机端需带 `X-SmartPets-Token: <token>` 或 `Authorization: Bearer <token>`；留空则保持旧协议兼容；
- 快照先进内存再按 60 秒节流落盘，端口被占会冒气泡提示，不再静默失败；
- 不联网、不上传、不写云，断网照常工作；数据用途仅限本机渲染，配置里可逐项关掉某个模块的展示。

## 目录

```
src/                  前端（TypeScript，无框架）
  main.ts             窗口入口：行为机、主循环、限帧与 DPR 控制
  pet.ts              角色渲染：姿态参数、主题滤镜与绘制
  skeleton.ts         分层骨骼：耳朵/尾巴/头部摆动 + 眨眼，腿层按原样贴回
  state.ts            状态类型与动作契约
  healthStrip.ts      指标条渲染与快照读取
  reminder.ts         提醒接线：信号采集、频控、气泡确认
  health/insight.ts   提醒打分与频控纯函数
  modules/            模块契约、注册表、宿主与四个内置模块
  settings.ts         设置窗逻辑
src-tauri/src/        原生层：窗口、托盘、命令
  health/             健康快照模型与缓存（自写）
docs/                 设计与红线文档（先定契约再写实现）
```

文档索引：

- 工程红线与出包检查表：`docs/engineering-charter.md`
- 模块平台与模块契约：`docs/module-platform.md`
- 指标条与小组件版式：`docs/health-strip-design.md`
- 性能预算：`docs/performance-budget.md`
- 配置与授权：`docs/config-and-auth.md`
- 命名与安装位：见下方「安装位与命名」
- 本地文件速查：`docs/file-search-module.md`

## 开发

```bash
npm install
npm run build                 # 前端产物 → dist/
cd src-tauri && cargo build --release
```

macOS 出包（必须在 macOS 上跑，依赖 Apple SDK 与系统打包工具）：

```bash
./scripts/build-macos.sh              # 当前架构 release
./scripts/build-macos.sh --universal  # Intel + Apple Silicon
```

Windows 出包在 Windows 主机上执行 `cargo tauri build`，NSIS 安装流程定义在 `installer.nsi`。仓库没有 Linux 交叉编译脚本。

> 打包前确认 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`installer.nsi`
> 四处版本号一致；`dist/` 必须是刚 `npm run build` 出来的产物，否则装出来是旧页面。

## 运行时约定

| 项 | 值 |
| --- | --- |
| 应用标识 | `com.smartpets.pet` |
| 安装目录 | `%LOCALAPPDATA%\SmartPets` |
| 配置 / 数据目录 | `%APPDATA%\SmartPets`（macOS 为 `~/.config/SmartPets`） |
| 配置文件 | 上述目录下的 `config.json` |
| 健康缓存 | 同目录下的 `health-cache.json` |
| 快照接收端 | `127.0.0.1:17878` `POST /snapshot`，可选令牌头 |
| 帧率 | 30 fps（`FRAME_MS`），DPR 封顶 1.5 |

## 版本与变更

变更记录见 `CHANGELOG.md`；每版打一个 tag，历史提交即开发过程留档。

**每版出包后必须跑**：

```bash
./scripts/release.sh 0.0.2 "本次改了什么"
```

脚本会校验四处版本号一致、`CHANGELOG.md` 有对应小节、`dist/` 不是旧产物，
然后提交、打标签、推送；要只提交不推加 `--no-push`。
规矩：**版本号变了，就必须有对应的 commit + tag + 推送**，安装包挂到 Release。

## 安装位与命名

一处产品一套命名，互不共用目录与标识：安装目录 `%LOCALAPPDATA%\SmartPets`，
配置 `%APPDATA%\SmartPets\config.json`，卸载项 `...\Uninstall\SmartPets`，
自启值 `SmartPets`，应用标识 `com.smartpets.pet`，本地接收端 `127.0.0.1:17878`。
