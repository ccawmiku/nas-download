# NAS Download 界面设计

## 信息架构

| 区域 | 页面 | 日常操作 |
| --- | --- | --- |
| 总览 | [运行总览](screenshots/after/home-1440.png) | 从待处理计数、近期任务、推送回执和平台服务状态开始排查 |
| 采集与归档 | 浏览器采集、下载任务、处理工作区、媒体归档 | 跟踪提交、下载、转换、校验、入库。Telegram 实时下载位于下载任务下 |
| 运维 | 失败恢复、系统日志、依赖版本 | 失败恢复页按异常来源提供入口。版本检查位于独立页面 |
| 配置 | 平台配置、系统设置 | 五个平台各有配置页。系统设置按访问、告警、浏览器授权和维护分组 |

顶栏提供全局添加链接、刷新和外观。中等宽度使用图标侧栏，手机使用原生导航对话框。已有 `#home`、`#push:x`、`#push:xhs`、`#downloads:telegram`、`#workspace`、`#records`、`#errors`、`#settings:<platform>`、`#settings:general` 和 `#logs` 链接继续有效。媒体列表视图继续使用已有的 `nas_records_view` 浏览器偏好。

## 交互与组件

| 组件 | 行为 |
| --- | --- |
| 导航 | 链接有当前页状态，键盘可跳到主要内容。窄屏弹层支持 Escape、显式关闭及点击遮罩，关闭后返回触发按钮 |
| 页面标题、面板、表单 | 标题和操作按阅读顺序排列。平台页用分区入口直达凭证、调度、同步来源、目录或高级参数 |
| 列表、状态标签、分页 | 状态同时呈现文字与色彩。保留服务器分页和过滤，加载、无数据、错误分别显示 |
| 对话框与抽屉 | 原生焦点约束和恢复。危险操作确认优先聚焦取消。媒体抽屉可逐个预览同一条记录的图片和视频 |
| 工作台 | 保留 X 右侧、小红书左侧悬浮入口。顶栏提供分区入口，采集和失败反馈随内部滚动保持可见 |
| 操作反馈 | 浏览器采用行内状态、进度和操作通知。后台脚本继续使用浏览器扩展原有通知及回执 |

浅色、深色使用同一组语义键，控制台默认跟随系统，也提供手动覆盖。工作台跟随浏览器系统配色。按钮、输入框、表面、边框、文字、状态、焦点、间距、圆角、图标尺寸及动效时长来自 [tokens.json](../../tools/ui/tokens.json)。控制台用分层 CSS 和按可用宽度查询的表单、总览布局。工作台共享样式和生成器，并继续通过 Shadow DOM 隔离宿主 CSS。

运行 `python tools/ui/generate_styles.py` 更新控制台 CSS 和两个前台脚本。脚本只依赖原有扩展接口，发行文件内嵌样式，可独立安装。CI 使用 `--check` 验证生成产物同步。

## 功能迁移

下表中的手动操作均可使用合成数据复查。自动化覆盖范围见[验证记录](verification.md)。

| 原位置与操作 | 新位置 | 现有契约或数据 | 验证路径 |
| --- | --- | --- | --- |
| 总览 · 服务心跳、平台配置状态、最近同步和下次调度 | 运行总览 · 平台运行与调度 | `GET /api/overview` | 检查在线与离线平台，点击平台设置和立即同步 |
| 总览 · 下载、处理、入库和异常计数、最近任务 | 运行总览 · 计数区、最近任务 | `GET /api/overview`、`GET /api/workspace` | 查看并发任务，打开记录抽屉，从计数进入相关页 |
| 总览 · 固定依赖版本与上游检查 | 运维 · 依赖版本 | `GET /api/overview`、`POST /api/updates/check` | 检查候选版本、更新时间、跳转及手动检查 |
| 浏览器推送 · X 和小红书推送状态、基线数量、历史分页、任务联动 | 浏览器采集 · 摘要和推送流水 | `GET /api/browser-push/status`、`GET /api/detail/tasks/:id` | 筛选平台、检查 401 回执、打开下游任务 |
| 浏览器推送 · 查看、复制、轮换和接口资料 | 浏览器采集 · 推送授权与接口 | `GET /api/browser-push/token`、`POST /api/browser-push/token/rotate` | 打开授权、隐藏或复制、取消及确认轮换 |
| 全局和下载页 · 添加链接，X 非直推确认 | 顶栏、下载任务 · 添加链接 | `POST /api/tasks`、`POST /api/telegram/api/downloads/links` | 校验链接、检查 X 确认、提交请求、关闭恢复焦点 |
| 下载 · 平台任务、平台和状态筛选、分页、详情、停止和重试 | 下载任务 · 平台任务 | `GET /api/tasks`、`POST /api/tasks/:id/:action` | 查看并发、失败、加载和空状态，检查非直推重试确认 |
| 下载 · X 直推重试与旧链路重试选项 | 下载任务 · 重试失败下载 | `POST /api/tasks`，保留 `direct_only` 参数 | 取消或选择旧链路、直推，核对提交参数 |
| 下载 · Telegram 连接、重连、暂停恢复、限速、当前进度、失败重试及历史 | 下载任务 · Telegram 实时下载 | `/api/telegram/api/*` | 查看凭证异常、实时/历史状态和控制入口 |
| 工作区 · 节省空间、处理阶段、软降级状态、查看文件、重试、删除 | 处理工作区 | `/api/workspace`、`/api/assets`、`/api/detail/assets/:id`、`/api/assets/:id/:action` | 模拟服务离线和转码失败，验证确认删除 |
| 媒体记录 · 瀑布流、列表、平台与状态筛选、作品搜索、分页 | 媒体归档 | `GET /api/records` 和 `nas_records_view` | 验证分页、视图记忆、仅本页类型筛选、长列表 |
| 媒体记录 · 原件、多文件、预览、重试 | 媒体归档 · 详情 | `/api/records/:platform/:id/{thumb,file}`、`POST /api/tasks` | 键盘打开、逐文件切换、视频元数据、原件入口和重试 |
| 错误列表 · 过滤、失败原因、原链接及隐藏 | 运维 · 失败恢复 | `GET /api/errors`、`DELETE /api/errors/:platform/:id` | 查找长 URL、查看原因和隐藏入口 |
| Telegram 设置 · 账号与访问、批次和重试、目录、工作区 | 平台配置 · Telegram | `PATCH /api/platforms/telegram/settings`、`PATCH /api/settings` | 正常提交字段，核对用户 ID 类型与凭证留空语义 |
| 小红书设置 · 图片视频下载、归档命名、请求重试、备用 Cookie | 平台配置 · 小红书 | `PATCH /api/platforms/xhs/settings`、`PATCH /api/settings` | 分区跳转，检查三类归档目录和历史 Cookie 表单 |
| X 设置 · 停止条件、来源、媒体重试、计划、旧 Cookie 和测试 | 平台配置 · X | `PATCH /api/platforms/x/settings`、`/api/settings`、`POST /api/tasks` | 旧链路开关和测试保留确认，核对表单与任务参数 |
| Pixiv 设置 · OAuth、收藏来源、停止条件、媒体与重试 | 平台配置 · Pixiv | `PATCH /api/platforms/pixiv/settings`、`/api/settings`、`POST /api/tasks` | 检查授权发起与回调、配置保存 |
| 抖音设置 · Cookie、启用/移除同步来源、停止条件、命名和重试 | 平台配置 · 抖音 | `PATCH /api/platforms/douyin/settings`、`PATCH /api/settings` | 查看来源编辑、开关和持久化 |
| 通用设置 · 登录密码、访问控制、浏览器推送授权 | 系统设置 · 登录与访问、浏览器授权 | `/api/settings`、`GET /api/browser-push/token` | 登录启动指引、登出、密码及部署锁定状态 |
| 通用设置 · Bark、日志行数、工作区策略 | 系统设置 · 异常告警、日志与工作区 | `/api/notifications`、`/api/settings` | 分别保存设置、读取转码和入库策略 |
| 登录与退出 | 登录页、侧栏底部 | `/api/auth/{status,login,logout}` | 登录、退出、跳回原路由 |
| 日志 · 短预览、完整分页、搜索、平台、导出 | 运维 · 系统日志 | `GET /api/logs`、`GET /api/logs/export/all` | 搜索、切换完整模式并下载日志 |
| X 工作台 · 入口、增量、截止、自动加载、基线及已捕获推文 | X · 增量采集、已捕获 | 原 GraphQL 捕获、GM 存储键、`/api/x/{reconcile,direct,baseline}` | 合成点赞响应、增量对账、基线及回执 |
| X 工作台 · 失败同步、忽略、打开详情、自动直推、后台试跑、每日锁 | X · 失败恢复、采集与每日后台设置 | `/api/browser-push/{errors,report}`、原后台协议 | 单元回归、扩展配置和连接测试 |
| 小红书工作台 · 单篇、分类、自动加载、增量、早停、失败追捕、详情抓图及重推 | 小红书 · 单篇、批量、失败恢复 | 原 API Hook、GM 存储键及 `/api/xhs/{reconcile,links,direct}` | 合成响应、签名链接、增量去重及失败进度 |
| 小红书工作台 · 后台主页、点赞收藏计划、试跑、每日锁 | 小红书 · 后台、设置 | 原计划、GM 监听与后台回执 | 前台和后台集成冒烟、旧版配置读取 |
| 两个后台脚本 · 每日调度、失败次数、原生通知和运行结果 | 原扩展通知及前台工作台回执 | 原扩展调度和跨页存储 | 原单元与扩展配置回归，两者没有独立页面 |

所有平台表单字段、默认值和高级字段清单见 [fields.ts](../../frontend/src/fields.ts)。接口的路径、方法、请求数据、认证和存储语义沿用原实现。
