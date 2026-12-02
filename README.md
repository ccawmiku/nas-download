# NAS Download v4

为自托管 NAS 集中管理 Telegram、小红书、X、Pixiv 和抖音下载。控制台用于配置平台和调度、提交链接、查看任务与归档记录，以及重试失败项；X 和小红书也可从已登录的浏览器提交下载。

## 部署

使用 [compose.v4.yml](compose.v4.yml) 和 [.env.v4.example](.env.v4.example)。当前 Compose 使用 Linux amd64 发布镜像，只将控制台的 `14001` 端口对外映射。媒体服务默认映射 `/dev/dri/renderD128`，用于 Intel QSV 转码；部署前确认设备及权限。

```sh
cp .env.v4.example .env
```

在私有 `.env` 中设置生成的 `INTERNAL_API_TOKEN`、所需镜像标签和 NAS 路径，并检查 Compose 的各平台媒体绑定。验证期间可用 `NAS_SCHEDULER=false` 暂停核心定时调度。首次从旧版本迁移，应先准备状态目录并备份既有配置、会话和平台数据库，见 [迁移与回退](docs/V4_MIGRATION.md)。[scripts/prepare-v4.sh](scripts/prepare-v4.sh) 需要 root 权限及已有的 `platforms/`、`telegram/` 数据目录。

```sh
docker compose -f compose.v4.yml config --quiet
docker compose -f compose.v4.yml pull
docker compose -f compose.v4.yml up -d --no-build
```

打开 `http://NAS-IP:14001`，按需配置控制台密码、平台凭据、目标目录及调度周期。使用自建镜像时，核对 Compose 中的构建上下文和当前源代码，再运行 `docker compose -f compose.v4.yml up -d --build`。CI 在 `v*` 标签上发布镜像，具体标签以所选版本为准。

| 变量 | 用途 |
| --- | --- |
| `NAS_DOWNLOAD_ROOT` | 平台配置、旧状态及 v4 状态所在宿主目录。 |
| `NAS_WORKSPACE_HOST` | 待转换媒体、交付状态所在的宿主工作区。 |
| `NAS_DOWNLOAD_VERSION`、`NAS_DOWNLOAD_PORT` | 五个镜像共用的版本标签，以及控制台宿主端口。 |
| `INTERNAL_API_TOKEN`、`NAS_SCHEDULER` | 内部服务鉴权，以及核心定时调度开关。浏览器推送使用控制台单独签发的令牌。 |

## 服务和数据

| 服务 | 职责 |
| --- | --- |
| `console` | FastAPI 调度与 REST API、SQLite 记录、React 控制台、缩略图和 Bark 告警。 |
| `engines` | X、Pixiv、抖音任务，以及 X 浏览器直推的媒体下载。 |
| `xhs` | 小红书链接队列与直推下载，运行独立的 XHS-Downloader。 |
| `telegram-worker` | Telethon 会话、下载历史与交付恢复。 |
| `media` | 工作区媒体处理、完整性检查和归档，转换无收益时可以保留原件。 |

状态分为 `v4/core`、`v4/execution` 与各平台原配置、数据库和会话。媒体和工作区以独立宿主机路径挂载。迁移从已有记录导入状态，旧 Instagram 记录仍可保留为历史。部署和恢复时分别保留这些数据，凭据、Cookie 和 session 放在仓库外。[架构与数据流程](docs/V4_ARCHITECTURE.md)

## 浏览器推送

从 [tools/userscripts/](tools/userscripts/) 在 Tampermonkey 安装目标平台的工作台脚本。在控制台“浏览器推送”获取 `X-NAS-Submit-Token`，到工作台填入控制台地址和令牌后测试连接。启用后台定时需额外安装对应 `bg` 脚本，并使用支持其定时 API 的客户端。

- **X** 使用 [x-nas-queue.user.js](tools/userscripts/x-nas-queue.user.js)，按推文 ID 核对归档与历史基线，并提交媒体或重试失败项。[后台脚本](tools/userscripts/x-nas-bg.user.js)
- **小红书**使用 [xhs-docker-queue.user.js](tools/userscripts/xhs-docker-queue.user.js)，按作品 ID 核对点赞与收藏，支持提交链接、详情页媒体和失败重试。[工作台说明](docs/XHS_BROWSER_WORKBENCH.md) · [后台脚本](tools/userscripts/xhs-nas-bg.user.js)

## 开发与验证

CI 使用 Python 3.12 和 Node.js 22。先在虚拟环境中安装本地测试依赖，并按需安装 Playwright Chromium：

```sh
python -m pip install -r _integrated/requirements.txt -r core/requirements.txt Pillow pytest PyYAML pillow-heif==1.8.1
python -m playwright install chromium
python -m pytest tests -q
python -m unittest test_integrated.py test_integration.py
node --test tests/test_xhs_userscript.cjs tests/test_x_userscript.cjs
node --experimental-strip-types --test tests/test_task_outcome.mjs
npm --prefix frontend ci
npm --prefix frontend run build
```

Telegram 有单独的[运行与测试说明](services/telegram/README.md)。五个镜像的构建和导入检查见 [GitHub Actions](.github/workflows/ci.yml)。保留原版 Compose、`_integrated/` 和 `_src/`，用于旧版验证及部分引擎代码；上游来源见 [PROVENANCE.md](PROVENANCE.md)。
