import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { names, stopText, kinds, stamp } from "../format";
import { type Act, type Open } from "../api";
import { useData } from "../hooks/useData";
import { Badge, Mark, Empty, Panel, DataStatus, Pager, FilterBar } from "../ui/primitives";
import { type ConfirmSpec, ConfirmDialog } from "../ui/dialogs";
import { Telegram } from "./telegram";
import { taskOutcome } from "../taskOutcome";

export function Downloads({
  act,
  open,
  initial = "",
  add,
}: {
  act: Act;
  open: Open;
  initial?: string;
  add: () => void;
}) {
  const [tab, setTab] = useState(initial === "telegram" ? "telegram" : "tasks"),
    [platform, setPlatform] = useState(""),
    [q, setQ] = useState(""),
    [state, setState] = useState(""),
    [page, setPage] = useState(1),
    [confirmSpec, setConfirmSpec] = useState<ConfirmSpec | null>(null);
  const { value: data, error } = useData(
    tab === "tasks" ? `/api/tasks?page=${page}&platform=${platform}&state=${state}&q=${encodeURIComponent(q)}` : null,
  );
  useEffect(() => setPage(1), [platform, q, state]);
  return (
    <>
      <div className="page-title">
        <div>
          <h1>下载任务</h1>
          <p>跟踪平台任务与 Telegram 实时下载。</p>
        </div>
        <button className="primary" onClick={add}>
          <Plus size={16} />
          添加链接
        </button>
      </div>
      <div className="tabs">
        <button
          className={tab === "tasks" ? "selected" : ""}
          aria-pressed={tab === "tasks"}
          onClick={() => setTab("tasks")}
        >
          平台任务
        </button>
        <button
          className={tab === "telegram" ? "selected" : ""}
          aria-pressed={tab === "telegram"}
          onClick={() => setTab("telegram")}
        >
          Telegram 实时下载
        </button>
      </div>
      {tab === "telegram" ? (
        <Telegram act={act} open={open} />
      ) : (
        <Panel
          title="任务列表"
          extra={
            platform !== "telegram" && (
              <button
                className="link-button"
                onClick={async () => {
                  const targets = platform ? [platform] : ["x", "pixiv", "douyin", "xhs"];
                  if (targets.includes("x")) {
                    setConfirmSpec({
                      title: "确认重试 X 失败下载",
                      description:
                        "若库中混有早期旧链路（sync / links / v3 导入）失败的推文记录，普通重试会启动 Docker Playwright 无头浏览器并读取本地 x_cookies.txt。推荐选择「仅重试直推记录」（全程免 Cookie、免浏览器）。",
                      primaryLabel: "仅重试直推记录（免 Cookie）",
                      onPrimary: async () => {
                        for (const key of targets) {
                          await act("/api/tasks", {
                            platform: key,
                            kind: "retry",
                            ...(key === "x" ? { payload: { direct_only: true } } : {}),
                          });
                        }
                      },
                      secondaryLabel: "包含旧链路记录（将使用无头浏览器与 Cookie）",
                      onSecondary: async () => {
                        for (const key of targets) {
                          await act("/api/tasks", { platform: key, kind: "retry" });
                        }
                      },
                    });
                    return;
                  }
                  for (const key of targets) {
                    await act("/api/tasks", { platform: key, kind: "retry" });
                  }
                }}
              >
                重试{names[platform] || "全部"}失败下载
              </button>
            )
          }
        >
          <FilterBar
            {...{ platform, setPlatform, q, setQ, state, setState }}
            states={[
              "queued",
              "running",
              "complete",
              "failed",
              "limited",
              "interrupted",
              "cancelled",
            ]}
          />
          {error && data && <p className="inline-error" role="alert">{error}</p>}
          {!data ? <DataStatus loading="正在读取任务" error={error} /> : data.items.length ? (
            <div className="data-list">
              {data.items.map((r: any) => (
                <div className="data-row" key={r.id}>
                  <button
                    className="row-content"
                    onClick={() => open("task", r)}
                  >
                    <Mark platform={r.platform} />
                    <div>
                      <strong>
                        {names[r.platform]} · {kinds[r.kind]}
                      </strong>
                      <small>
                        {r.error ||
                          r.result?.message ||
                          stopText(r.result) ||
                          stamp(r.created)}
                      </small>
                      {taskOutcome(r).summary && (
                        <small>
                          {taskOutcome(r).summary}
                          {r.progress?.known_threshold
                            ? ` · 连续已下载 ${r.progress.known_consecutive || 0}/${r.progress.known_threshold}`
                            : ""}
                        </small>
                      )}
                    </div>
                  </button>
                  <Badge state={taskOutcome(r).state} />
                  <div className="row-actions">
                    {["queued", "running"].includes(r.state) && (
                      <button
                        onClick={() => act(`/api/tasks/${r.id}/cancel`, {})}
                      >
                        停止
                      </button>
                    )}
                    {["failed", "limited", "interrupted", "cancelled"].includes(
                      r.state,
                    ) && (
                      <button
                        onClick={() => {
                          const isRiskyXTask =
                            r.platform === "x" &&
                            r.kind !== "direct" &&
                            !(r.kind === "retry" && r.payload?.direct_only);
                          const runTaskRetry = () =>
                            act(`/api/tasks/${r.id}/retry`, {});
                          if (isRiskyXTask) {
                            const modeDesc =
                              r.kind === "test"
                                ? "读取本地 x_cookies.txt 并调用 yt-dlp --simulate 向 X 发请求（不启动无头浏览器）"
                                : "启动 Docker Playwright 无头浏览器并读取本地 x_cookies.txt 访问 X";
                            setConfirmSpec({
                              title: `确认重试 X 旧链路任务（${kinds[r.kind] || r.kind}）？`,
                              description: `该历史任务属于旧链路类型（非 direct 直推），重新入队执行将会${modeDesc}。确定要继续吗？`,
                              primaryLabel: "确认重试",
                              onPrimary: runTaskRetry,
                            });
                            return;
                          }
                          runTaskRetry();
                        }}
                      >
                        重试
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty />
          )}
          {data && (
            <Pager page={page} total={data.total} limit={30} onPage={setPage} />
          )}
        </Panel>
      )}
      <ConfirmDialog spec={confirmSpec} onClose={() => setConfirmSpec(null)} />
    </>
  );
}
