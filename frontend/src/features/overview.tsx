import { Download, Layers3, SlidersHorizontal, ArrowUpRight, ArrowRight, RefreshCw, Check, TriangleAlert, Radio } from "lucide-react";
import { names, kinds, stamp } from "../format";
import { type Act, type Open } from "../api";
import { useData } from "../hooks/useData";
import { Badge, Mark, Empty, Panel } from "../ui/primitives";
import { PushPlatformCard } from "./push";
import { taskOutcome } from "../taskOutcome";

export function Home({
  act,
  go,
  open,
}: {
  act: Act;
  go: (s: string) => void;
  open: Open;
}) {
  const { value: data, error } = useData("/api/overview"),
    workspace = useData("/api/workspace");
  if (!data)
    return <div className="loading">{error || "正在读取 NAS 状态…"}</div>;
  const task = data.counts.tasks,
    assets = data.counts.assets;
  const pending = (task.queued || 0) + (task.running || 0),
    working =
      (assets.queued || 0) +
      (assets.processing || 0) +
      (assets.publishing || 0),
    activeErrors = Number(data.counts?.errors || 0);
  const bp = data.browser_push || {};
  return (
    <>
      {error && <div className="notice warning">{error}</div>}
      <div className="overview-intro compact">
        <div>
          <span className="eyebrow">控制台总览 · {data.version || "v4"}</span>
          <h1>浏览器直推与自动化归档</h1>
        </div>
        <div className="overview-actions">
          <button onClick={() => go("push")}>
            <Radio size={15} />
            推送监控与授权
          </button>
          <div className="system-pill">
            <Layers3 size={17} />
            <span>
              {workspace.value
                ? workspace.value.available
                  ? "工作区就绪"
                  : "原件直存"
                : "检查工作区…"}
              <small>
                {workspace.value
                  ? workspace.value.available
                    ? "自动转码 / 压缩入库"
                    : "工作区不可用 · 直接入库"
                  : "读取处理服务状态"}
              </small>
            </span>
          </div>
        </div>
      </div>
      <div className="metrics">
        {[
          [Download, "下载队列", pending, "待运行与正在运行", () => go("downloads")],
          [Layers3, "工作区", working, "等待转换与正在入库", () => go("workspace")],
          [Check, "已入库", assets.complete || 0, "工作区处理完成", () => go("records")],
          [TriangleAlert, "需要处理", activeErrors, "待处理的下载错误", () => go("errors")],
        ].map(([Icon, title, n, sub, onClick]: any) => (
          <button className="metric metric-btn" key={title} onClick={onClick}>
            <span className="metric-label">
              <Icon size={16} />
              {title}
            </span>
            <strong>{n}</strong>
            <small>{sub}</small>
          </button>
        ))}
      </div>
      <Panel
        title="Chrome → NAS 实时推送状态"
        extra={
          <button className="link-button" onClick={() => go("push")}>
            查看完整流水与 Token <ArrowRight size={14} />
          </button>
        }
      >
        <div className="push-summary-grid">
          <PushPlatformCard
            platform="x"
            summary={bp.x}
            open={open}
            onDetail={() => go("push:x")}
          />
          <PushPlatformCard
            platform="xhs"
            summary={bp.xhs}
            open={open}
            onDetail={() => go("push:xhs")}
          />
        </div>
      </Panel>
      <Panel
        title="平台执行与调度状态"
        extra={
          <button className="link-button" onClick={() => go("settings")}>
            管理平台 <ArrowRight size={14} />
          </button>
        }
      >
        <div className="platform-cards">
          {data.platforms.map((p: any) => {
            const online = data.workers.some(
              (w: any) =>
                w.roles.includes(p.key) && Date.now() / 1000 - w.updated < 60,
            );
            const isDirectPush = p.key === "x" || p.key === "xhs";
            return (
              <div className="platform-card" key={p.key}>
                <div className="platform-top">
                  <Mark platform={p.key} />
                  <div>
                    <h3>{p.name}</h3>
                    <span className={`connection ${online ? "online" : ""}`}>
                      {p.key === "telegram"
                        ? data.workers.some(
                            (w: any) =>
                              w.roles.includes("telegram") &&
                              w.details.running &&
                              Date.now() / 1000 - w.updated < 60,
                          )
                          ? "机器人已连接"
                          : "机器人未连接"
                        : online
                          ? "下载服务在线"
                          : "下载服务离线"}
                    </span>
                  </div>
                  <button
                    aria-label={`打开${p.name}设置`}
                    className="icon-button"
                    onClick={() => go("settings:" + p.key)}
                  >
                    <SlidersHorizontal size={16} />
                  </button>
                </div>
                <div className="tile-info">
                  <span className="chip">{p.workspace ? "经过工作区" : "直接归档"}</span>
                  <span className="chip">
                    {isDirectPush
                      ? "浏览器直推"
                      : p.max_minutes
                        ? `上限 ${p.max_minutes} 分钟`
                        : "实时队列"}
                  </span>
                </div>
                <div className="tile-bottom">
                  {p.latest ? (
                    <Badge state={taskOutcome(p.latest).state} />
                  ) : (
                    <span className="muted-text">等待任务</span>
                  )}
                  <button
                    className="link-button"
                    onClick={() =>
                      isDirectPush
                        ? go(`push:${p.key}`)
                        : p.key === "telegram"
                          ? go("downloads:telegram")
                          : act("/api/tasks", { platform: p.key })
                    }
                  >
                    {p.key === "x"
                      ? "X 推送明细"
                      : p.key === "xhs"
                        ? "小红书推送明细"
                        : p.key === "telegram"
                          ? "查看下载"
                          : "立即同步"}
                  </button>
                </div>
                {p.latest && taskOutcome(p.latest).summary && (
                  <small className="task-summary">
                    {taskOutcome(p.latest).summary}
                  </small>
                )}
                <small className="next-run">
                  {p.key === "telegram" || isDirectPush
                    ? "最近成功下载"
                    : "最近成功同步"}{" "}
                  {p.last_success ? stamp(p.last_success) : "暂无记录"}
                </small>
                {!isDirectPush && p.next_run && (
                  <small className="next-run">
                    下次定时 {stamp(p.next_run)}
                  </small>
                )}
              </div>
            );
          })}
        </div>
      </Panel>
      <div className="split-grid">
        <Panel
          title="最近任务"
          extra={
            <button className="link-button" onClick={() => go("downloads")}>
              查看全部 <ArrowRight size={14} />
            </button>
          }
        >
          {data.recent.length ? (
            data.recent.map((r: any) => (
              <button
                className="activity-row"
                key={r.id}
                onClick={() => open("task", r)}
              >
                <Mark platform={r.platform} />
                <span className="activity-main">
                  <strong>
                    {names[r.platform]} · {kinds[r.kind]}
                  </strong>
                  <small>{r.error || stamp(r.created)}</small>
                  {taskOutcome(r).summary && (
                    <small>{taskOutcome(r).summary}</small>
                  )}
                </span>
                <Badge state={taskOutcome(r).state} />
              </button>
            ))
          ) : (
            <Empty
              title="准备接收新内容"
              text="添加链接或启动平台同步，即可查看完整进度。"
            />
          )}
        </Panel>
        <Panel
          title="上游版本"
          extra={
            <button
              className="icon-button"
              aria-label="检查上游更新"
              onClick={() => act("/api/updates/check", {})}
            >
              <RefreshCw size={16} />
            </button>
          }
        >
          <p className="panel-description">
            每 6 小时自动检查。显示可评估的版本，更新由你决定。
          </p>
          {data.updates.items?.map((r: any) => (
            <a
              className="upstream-row"
              key={r.key}
              href={r.url}
              target="_blank"
              rel="noreferrer"
            >
              <div>
                <strong>{r.key === "xhs" ? "XHS-Downloader" : r.key}</strong>
                <small>
                  当前 {r.installed} {r.candidate ? "→ " + r.candidate : ""}
                </small>
                {r.note && <small>{r.note}</small>}
              </div>
              <span className={`update-label ${r.status}`}>
                {(
                  {
                    review: "可评估",
                    current: "已是当前版本",
                    unavailable: "检查失败",
                  } as any
                )[r.status] || "尚未检查"}{" "}
                <ArrowUpRight size={13} />
              </span>
            </a>
          )) || <Empty title="正在检查版本" text="首次检查需要连接 GitHub。" />}
          <div className="panel-footer">
            最近检查 {stamp(data.updates.checked_at)}
          </div>
        </Panel>
      </div>
    </>
  );
}
