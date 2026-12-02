# 界面验证

## 截图

基准提交为 `ce13918`。两版使用相同的合成 API 数据、媒体文件、宿主页面与视口，不需要生产 NAS、平台账号或个人媒体。

| 界面 | 重构前 | 重构后 |
| --- | --- | --- |
| 桌面总览 | [1440 × 900](screenshots/before/home-1440.png) | [1440 × 900](screenshots/after/home-1440.png) |
| 手机和移动导航 | [360 × 800](screenshots/before/home-360.png) · [菜单](screenshots/before/mobile-navigation.png) | [360 × 800](screenshots/after/home-360.png) · [菜单](screenshots/after/mobile-navigation.png) · [深色](screenshots/after/home-dark-mobile.png) |
| 浏览器推送 | [推送](screenshots/before/push.png) | [采集与授权](screenshots/after/push.png) |
| 下载和 Telegram | [下载](screenshots/before/downloads.png) · [Telegram](screenshots/before/downloads-telegram.png) | [下载](screenshots/after/downloads.png) · [Telegram](screenshots/after/downloads-telegram.png) |
| 媒体与工作区 | [媒体](screenshots/before/records.png) · [工作区](screenshots/before/workspace.png) | [归档](screenshots/after/records.png) · [工作区](screenshots/after/workspace.png) · [图片详情](screenshots/after/media-details.png) · [视频详情](screenshots/after/video-details.png) |
| 运维 | [错误](screenshots/before/errors.png) · [日志](screenshots/before/logs.png) | [失败恢复](screenshots/after/errors.png) · [日志](screenshots/after/logs.png) · [依赖版本](screenshots/after/updates.png) |
| 设置 | [平台](screenshots/before/settings.png) · [通用](screenshots/before/settings-general.png) | [平台](screenshots/after/settings.png) · [系统](screenshots/after/settings-general.png) |
| X 工作台 | [桌面](screenshots/before/x-workbench.png) | [桌面](screenshots/after/x-workbench.png) · [窄屏深色](screenshots/after/x-workbench-dark.png) |
| 小红书工作台 | [桌面](screenshots/before/xhs-workbench.png) | [桌面](screenshots/after/xhs-workbench.png) · [窄屏深色](screenshots/after/xhs-workbench-dark.png) |

完整目录另有 [1920](screenshots/after/home-1920.png)、[1280](screenshots/after/home-1280.png)、[1024](screenshots/after/home-1024.png)、[768](screenshots/after/home-768.png)、[390](screenshots/after/home-390.png) 截图和[加载](screenshots/after/tasks-loading.png)、[无任务](screenshots/after/tasks-empty.png)、[API 失败](screenshots/after/tasks-failed.png)等状态。

## 浏览器迭代

1. 初版同屏对比发现双列总览中的推送卡过高，近期任务下方留白较大。将首页推送改为可进入详情的紧凑摘要，保持最近状态和错误计数。工作台的模拟宿主将 `div` 字体覆盖为等宽字，修正面板自身的字体声明。增加按键打开归档和原生逐文件选择，用合成视频验证实际读取。
2. 第二轮使用 axe-core 检查发现 Telegram 和 Pixiv 图标字样对比度低于 4.5:1，调整平台标识前景色。实际截图还发现平台切换器继承了旧的纵向布局，导致大块空白。修正为可换行的横向导航，并将授权折叠区放到长流水之前。补充主题跨刷新、危险操作确认、五平台保存、Bark、日志下载和七个视口各路由溢出检查。

## 可复现检查

从仓库根目录执行。

```sh
npm ci --prefix frontend
npm run build --prefix frontend
npm ci --prefix tests
npm exec --prefix tests -- playwright install chromium
UI_AXE=1 UI_SCREENSHOTS=/tmp/nas-ui-after npm run test:ui --prefix tests
npm run test:workbenches --prefix tests
python tools/ui/generate_styles.py --check
```

使用系统浏览器可设置 `PLAYWRIGHT_EXECUTABLE_PATH`。脚本从生产构建加载页面，所有请求均在 Playwright 内拦截。测试数据只用于浏览器验证。视频样例可用 `ffmpeg -f lavfi -i 'testsrc2=size=320x180:rate=12' -t 0.8 -c:v libvpx -pix_fmt yuv420p tests/fixtures/ui-video.webm` 重新生成。

基线可以从独立工作树重建。

```sh
git worktree add --detach /tmp/nas-ui-baseline ce13918
npm ci --prefix /tmp/nas-ui-baseline/frontend
npm run build --prefix /tmp/nas-ui-baseline/frontend
UI_STAGE=before UI_CONSOLE_DIST=/tmp/nas-ui-baseline/frontend/dist \
  UI_USERSCRIPTS=/tmp/nas-ui-baseline/tools/userscripts \
  UI_SCREENSHOTS=/tmp/nas-ui-before npm run test:ui --prefix tests
```

| 检查 | 结果 |
| --- | --- |
| 后端 Pytest | 154 通过 |
| 仓库集成 unittest | 54 通过，系统 Chromium 通过 `CHROME_PATH` 传入 |
| Telegram 服务 Pytest | 87 通过 |
| X 和小红书脚本语法、核心逻辑、后台和推送结果 | 4 份脚本语法通过，19 项脚本用例与 7 项任务状态用例通过 |
| Chromium 控制台 | 宽 1920、1440、1280、1024、768、390、360 的路由布局，加载、空数据、并发、API 失败、转码失败、离线、凭证异常、登录及退出，以及媒体、表单、提交失败、确认、日志与主题操作通过 |
| Chromium 工作台 | 模拟宿主样式、SPA 跳转、窄屏、深色、键盘关闭与焦点恢复。X 增量提交和基线，小红书增量和后台回执，两个工作台的新旧连接配置通过 |
| axe-core | 控制台总览、归档、平台配置、失败恢复及深色总览自动规则通过 |
| TypeScript、Vite 与前端 npm audit | 通过。基线 JS/CSS gzip 为 95.32/8.74 kB，重构后为 98.22/9.80 kB。浏览器测试依赖位于 `tests/` |

## Modern Web Guidance 记录

读取发布仓库 README、安装说明和官方 Skill，用 Node 的非交互式 CLI 执行搜索、指南检索和前后扫描。

```sh
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@latest search "responsive navigation drawer"
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@latest search "lazy video viewport rendering"
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@latest retrieve navigation-drawer,html,responsive-design,size-aware-styling
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@latest retrieve lazy-load-video-and-audio,dark-mode-toggle,defer-rendering-heavy-content,declarative-dialog-popover-control,css
DISABLE_TELEMETRY=1 npx -y modern-web-guidance@latest legacy-scan frontend/src --json
```

| 指南 | 实现及验证 |
| --- | --- |
| `navigation-drawer`、`html` | 手机侧栏通过 `showModal()`、显式关闭、Escape、遮罩和触发按钮焦点恢复。危险操作沿用同一原生模态组件 |
| `responsive-design`、`size-aware-styling` | 总览、表单与工作台根据容器宽度切换布局，浮动面板的高度跟随 `dvh` 并提供 `vh` 回退 |
| `css`、`dark-mode-toggle` | 按层组织结构、组件和自适应样式。系统模式默认启用，手动切换保存于浏览器，多标签页同步。工作台共享语义颜色和动效时长 |
| `declarative-dialog-popover-control` | 顶栏外观使用声明式 Popover，旧浏览器使用原生 select。键盘 Escape 和选项关闭均可回到触发点 |
| `lazy-load-video-and-audio` | 列表保留显式视频尺寸，支持时使用原生 lazy。无原生支持时到达视口附近才绑定视频地址，打开详情时读取元数据 |
| `defer-rendering-heavy-content` | 日志长列表第 26 行起使用 `content-visibility: auto` 和固有块尺寸，保留服务器分页与原有刷新节奏 |

静态扫描的剩余项已逐一核对。主题通过受支持的 DOM 属性反映覆盖选项，`color-scheme` 由 CSS 控制。日志使用复制后反转以匹配 TS 的 ES2022 目标。开关保留有标签且可操作的 checkbox switch，适配浏览器对原生 switch 属性的支持差异。静态扫描仅覆盖一部分可检测规则。

## 已知边界

媒体类型过滤只适用于当前服务器分页。跨全库的类型检索需要现有记录 API 提供相应条件，或建立独立索引。Chrome 中验证了模拟响应和扩展 API 替身。真实 Tampermonkey、脚本猫安装界面、Safari/Firefox 和实际 NAS 的媒体硬件路径仍应按部署环境抽查。axe-core 的自动规则结果不等同于整站无障碍认证。
