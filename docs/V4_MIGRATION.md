# v3.0.3 → v4

v4 使用五个 GHCR 镜像。升级前先在隔离数据上验证所选 v4 版本，并备份正式状态。v3 到 v4 的部署使用本页流程。

## 已有 NAS

数据根仍为 /volume2/docker/nas-download。v4 新增 v4/core、v4/execution；媒体工作区为 /volume1/NDtempwork。配置、Cookie、refresh token、F2 数据库、XHS Volume 和 Telegram session 保持原路径。既有素材目录和容器内媒体路径继续使用。

prepare-v4.sh 只创建新状态/工作区目录，不替换凭证、不修改已有媒体。以 root 执行；随后用 `docker compose -f compose.v4.yml pull` 拉取发布镜像。需要自行构建时可使用 `build`。

## 切换前

1. 完成隔离验证，确认网页、归档路径、上游依赖与核显运行正常。
2. 等当前生产下载完成。停止旧的 nas-download、nas-download-telegram、nas-download-xhs-api，避免两个实例使用同一 session 或并发写平台数据库。
3. 保存旧 Compose、私有 .env、容器定义及全部 config/state/session/Volume 的一致性备份。备份只留在 NAS 私有目录。
4. 保留旧内部令牌；v4 的 `INTERNAL_API_TOKEN` 从私有 `.env` 读取。把 `NAS_DOWNLOAD_VERSION` 改为已完成隔离验证的 v4 镜像标签，当前示例见 [.env.v4.example](../.env.v4.example)，并将 v3 的部署配置保留在回退备份中。v4 默认要求统一控制台密码登录；已有统一控制台密码继续有效，旧 `TELEGRAM_ADMIN_PASSWORD` 不会自动用作控制台密码。首次部署或此前未设置统一控制台密码时，请在私有 `.env` 中设置 `NAS_CONSOLE_INITIAL_PASSWORD`。
5. 运行准备脚本，再 `docker compose -f compose.v4.yml up -d --no-build`。新版本只发布控制台 14001，Telegram/XHS 仅内部访问。先以 `NAS_SCHEDULER=false` 完成记录导入和连接验收，再恢复定时任务；迁移时应按旧任务的下一次运行时间写入 `due:x`、`due:pixiv`、`due:douyin`，避免切换后立即全量触发。
6. 首次启动只读取旧记录数据库，并将 Telegram JSON 一次性导入 SQLite。首轮收藏同步正常下载未完成内容，按连续已下载记录结束，并保存来源边界；不扫描旧媒体。
   旧小红书队列数据库没有文件清单，迁移保留来源/状态，按约定不补扫历史素材；历史文件预览不会凭空补齐。小红书队列检查周期也会迁移，可在其平台设置中修改。
7. 验证新链接/新收藏下载、Bot 接收、工作区转换、直接旁路、记录与文件预览、失败重试、分钟上限、日志导出和密码设置。

## 回退

先停止 v4 所有执行服务，确认没有媒体转换或入库进程；使用备份的旧 Compose 和已保留 v3.0.3 镜像启动。新旧 Telegram 不得同时启动。

Telegram v4 不会继续重写旧 downloads.json；v4 期间产生的新历史存于 downloads.sqlite3。回退后的旧网页不会显示这部分新历史，媒体本身已归档的文件仍在原目录。新工作区未完成原件及收据应保留，不能把工作区整体删掉。

需要回退到切换前数据库时，先另存 v4 运行期间的数据，再恢复备份。不要把新数据库直接覆盖为旧副本，否则新文件的记录会失去对应关系。

隔离预览不挂载生产素材、不使用生产账号/session、不自动同步。正式部署必须关闭 `NAS_PREVIEW` 隔离开关，并在确认旧 Telegram 容器停止后启动新机器人。
