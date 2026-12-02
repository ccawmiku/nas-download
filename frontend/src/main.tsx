import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  House,
  Download,
  Layers3,
  Images,
  LayoutGrid,
  List,
  Film,
  SlidersHorizontal,
  ScrollText,
  Search,
  Plus,
  ArrowUpRight,
  ArrowRight,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  X as Close,
  Menu,
  Check,
  TriangleAlert,
  ShieldCheck,
  Cpu,
  FolderOpen,
  Pause,
  Play,
  RotateCcw,
  LogOut,
  Send,
  Copy,
  KeyRound,
  Eye,
  EyeOff,
  Radio,
} from "lucide-react";
import { definitions, hidden, type Spec } from "./fields";
import { taskOutcome } from "./taskOutcome";
import "./styles.css";

const names: Record<string, string> = {
  telegram: "Telegram",
  xhs: "小红书",
  x: "X",
  pixiv: "Pixiv",
  douyin: "抖音",
};
const initials: Record<string, string> = {
  telegram: "TG",
  xhs: "红",
  x: "X",
  pixiv: "Px",
  douyin: "抖",
};
const stateNames: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  processing: "处理中",
  publishing: "正在入库",
  complete: "已完成",
  failed: "失败",
  partial_failed: "部分失败",
  all_failed: "全部失败",
  execution_failed: "执行失败",
  interrupted: "已中断",
  limited: "达到时长上限",
  cancelled: "已取消",
  deleted: "已删除",
  downloading: "下载中",
  retrying: "重试中",
  paused: "下载已暂停",
  verifying: "校验中",
};
const stopNames: Record<string, string> = {
  known_limit: "连续已下载达到阈值",
  checkpoint: "到达上次同步边界",
  marker: "到达指定停止标记",
  end: "已到列表末尾",
  manual: "链接处理完成",
  timeout: "达到分钟上限，本次未完成",
  cancelled: "用户停止",
  baseline: "已建立队列基线",
};
const connectionNames: Record<string, string> = {
  online: "已连接",
  connecting: "连接中",
  retry_wait: "等待重试",
  waiting_config: "等待配置",
  credential_error: "凭证异常",
};
function stopText(value: any) {
  if (!value?.stop_reason) return "";
  return `${stopNames[value.stop_reason] || value.stop_reason}${value.stop_reason === "known_limit" ? ` · ${value.known_consecutive}/${value.known_threshold}` : ""}`;
}
const kinds: Record<string, string> = {
  sync: "增量同步",
  links: "链接下载",
  direct: "浏览器直推",
  retry: "重试失败下载",
  test: "连接测试",
  "oauth-start": "Pixiv 登录授权",
  "oauth-finish": "保存 Pixiv 授权",
};
const pushStatusNames: Record<string, string> = {
  queued: "新入队",
  empty: "检查无新增",
  duplicate: "重复跳过",
  auth_error: "授权失败 (401)",
  error: "推送异常",
  ok: "连通正常",
};
const pushSourceNames: Record<string, string> = {
  bg: "每日后台",
  workbench: "工作台批量",
  single: "单条投稿",
  unknown: "其他来源",
};
const nav = [
  ["home", "总览", House],
  ["push", "浏览器推送", Send],
  ["downloads", "下载", Download],
  ["workspace", "工作区", Layers3],
  ["records", "媒体记录", Images],
  ["errors", "错误列表", TriangleAlert],
  ["settings", "平台与设置", SlidersHorizontal],
  ["logs", "日志", ScrollText],
] as const;
const stamp = (v: number | string) =>
  !v
    ? "—"
    : new Date(typeof v === "number" ? v * 1000 : v).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
const bytes = (n: number) =>
  !n
    ? "—"
    : n >= 1024 ** 3
      ? (n / 1024 ** 3).toFixed(2) + " GB"
      : n >= 1024 ** 2
        ? (n / 1024 ** 2).toFixed(1) + " MB"
        : (n / 1024).toFixed(1) + " KB";
function refresh() {
  window.dispatchEvent(new Event("nas-refresh"));
}
async function api(
  path: string,
  body?: unknown,
  method = "POST",
): Promise<any> {
  const response = await fetch(path, {
    cache: "no-store",
    ...(body === undefined
      ? {}
      : {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401)
    window.dispatchEvent(new Event("nas-unauthorized"));
  if (!response.ok)
    throw new Error(
      typeof data.detail === "string"
        ? data.detail
        : response.status === 401
          ? "请登录"
          : `请求失败（${response.status}）`,
    );
  return data;
}
function useData(path: string | null, interval = 5000) {
  const [value, setValue] = useState<any>(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (!path) {
      setValue(null);
      return;
    }
    let alive = true;
    const load = () =>
      api(path)
        .then((v) => {
          if (alive) {
            setValue(v);
            setError("");
          }
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    setValue(null);
    load();
    const timer = window.setInterval(load, interval);
    window.addEventListener("nas-refresh", load);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("nas-refresh", load);
    };
  }, [path, interval]);
  return { value, error };
}
function Badge({ state }: { state: string }) {
  return (
    <span className={`badge ${state}`}>
      <i />
      {stateNames[state] || state}
    </span>
  );
}
function Mark({ platform }: { platform: string }) {
  return (
    <span className={`platform-mark ${platform}`}>
      {initials[platform] || "N"}
    </span>
  );
}
function Logo() {
  return <span className="brand-symbol"><img src="/logo.svg" alt="" width={37} height={37} /></span>;
}
function Empty({
  title = "暂时没有记录",
  text = "新的任务开始后会显示在这里。",
}: {
  title?: string;
  text?: string;
}) {
  return (
    <div className="empty">
      <FolderOpen size={28} />
      <strong>{title}</strong>
      <p>{text}</p>
    </div>
  );
}
function Panel({
  title,
  extra,
  children,
  className = "",
}: {
  title: string;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      <div className="panel-heading">
        <h2>{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}
function Switch({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="switch-row">
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch-track" />
    </label>
  );
}
type Act = (path: string, body?: unknown, method?: string) => Promise<any>;
type Open = (kind: string, row: any) => void;

function PushBadge({ status }: { status: string }) {
  return (
    <span className={`badge push-${status}`}>
      <i />
      {pushStatusNames[status] || status}
    </span>
  );
}
type ConfirmSpec = {
  title: string;
  description: string;
  primaryLabel: string;
  onPrimary: () => void | Promise<void>;
  secondaryLabel?: string;
  onSecondary?: () => void | Promise<void>;
  cancelLabel?: string;
};
function Modal({
  label,
  className,
  onDismiss,
  dismissOnBackdrop = false,
  children,
}: {
  label: string;
  className: string;
  onDismiss: () => void;
  dismissOnBackdrop?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`modal-panel ${className}`}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onClick={dismissOnBackdrop ? (event) => {
        if (event.target !== event.currentTarget) return;
        const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right ||
            event.clientY < top || event.clientY > bottom) onDismiss();
      } : undefined}
    >
      {children}
    </dialog>
  );
}
function ConfirmDialog({
  spec,
  onClose,
}: {
  spec: ConfirmSpec | null;
  onClose: () => void;
}) {
  if (!spec) return null;
  return (
    <Modal className="dialog" label={spec.title} onDismiss={onClose}>
      <div className="drawer-heading">
        <h2>{spec.title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="关闭确认弹窗"
          onClick={onClose}
        >
          <Close size={20} />
        </button>
      </div>
      <div className="notice warning">{spec.description}</div>
      <div className="button-group" style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button type="button" onClick={onClose}>
          {spec.cancelLabel || "取消"}
        </button>
        {spec.secondaryLabel && spec.onSecondary && (
          <button
            type="button"
            onClick={async () => {
              const fn = spec.onSecondary!;
              onClose();
              await fn();
            }}
          >
            {spec.secondaryLabel}
          </button>
        )}
        <button
          type="button"
          className="primary"
          onClick={async () => {
            const fn = spec.onPrimary;
            onClose();
            await fn();
          }}
        >
          {spec.primaryLabel}
        </button>
      </div>
    </Modal>
  );
}
function PushPlatformCard({
  platform,
  summary,
  open,
  onDetail,
  baselineCount,
}: {
  platform: "x" | "xhs";
  summary: any;
  open: Open;
  onDetail?: () => void;
  baselineCount?: number;
}) {
  const last = summary?.last_push;
  const okToday = (summary?.today_success_count || 0) > 0;
  const errToday = (summary?.today_error_count || 0) > 0;
  const lastErr = last && ["error", "auth_error"].includes(last.status);
  const pillClass = lastErr || errToday ? "bad" : okToday ? "good" : "idle";
  const pillText = lastErr
    ? pushStatusNames[last.status] || "最近推送异常"
    : errToday
      ? `今日异常 ${summary.today_error_count} 次`
      : okToday
        ? summary.today_accepted > 0
          ? `今日已入库 ${summary.today_accepted} 条`
          : "今日已检查（无新增）"
        : last
          ? "今日尚未推送"
          : "暂未收到浏览器推送";

  return (
    <div className={`push-card ${pillClass}`}>
      <div className="push-card-head">
        <Mark platform={platform} />
        <div className="push-card-title">
          <strong>{names[platform]} 浏览器推送</strong>
          <small>
            今日检查 {summary?.today_pushes || 0} 次 · 新入队{" "}
            {summary?.today_accepted || 0}
            {summary?.today_error_count ? ` · 异常 ${summary.today_error_count}` : ""}
            {platform === "x" && Number(baselineCount || 0) > 0
              ? ` · 基线 ${baselineCount} 条`
              : ""}
          </small>
        </div>
        <span className={`push-pill ${pillClass}`}>{pillText}</span>
      </div>
      {last ? (
        <div className="push-card-body">
          <div className="push-card-meta">
            <span className="chip">{pushSourceNames[last.source_mode] || last.source_mode}</span>
            <PushBadge status={last.status} />
            <span className="muted-text">{stamp(last.created)}</span>
            {last.account && <span className="muted-text">账号 {last.account}</span>}
          </div>
          <p className="push-card-msg">
            {last.message ||
              `发现 ${last.discovered || 0} · 提交 ${last.submitted || 0} · 新入队 ${last.accepted || 0} · 重复跳过 ${last.skipped || 0}`}
          </p>
          <div className="push-card-foot">
            {last.task_id ? (
              <button
                className="link-button"
                onClick={() =>
                  open("task", {
                    id: last.task_id,
                    platform: last.platform || platform,
                    kind: platform === "x" ? "direct" : "links",
                    state: last.task_state || "queued",
                  })
                }
              >
                <Badge state={last.task_state || "queued"} />
                <span>
                  任务 #{last.task_id.slice(0, 8)}
                  {last.task_result?.downloaded !== undefined
                    ? `（已下 ${last.task_result.downloaded}${last.task_result.failed ? ` / 失败 ${last.task_result.failed}` : ""}）`
                    : ""}
                </span>
                <ArrowUpRight size={14} />
              </button>
            ) : (
              <span className="muted-text">无关联下载任务</span>
            )}
            {onDetail && (
              <button className="link-button" onClick={onDetail}>
                推送详情 <ArrowRight size={14} />
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="push-card-empty">
          <p>
            请在 Chrome 安装对应 ScriptCat 脚本并填写 Token，之后每次同步、检查或出错都会实时上报到这里。
          </p>
          {onDetail && (
            <button className="link-button" onClick={onDetail}>
              配置推送与 Token <ArrowRight size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
function Home({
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
function Pager({
  page,
  total,
  limit,
  onPage,
}: {
  page: number;
  total: number;
  limit: number;
  onPage: (n: number) => void;
}) {
  return (
    <div className="pager">
      <span>共 {total} 条</span>
      <div>
        <button
          className="icon-button"
          aria-label="上一页"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft size={17} />
        </button>
        <span>
          {page} / {Math.max(1, Math.ceil(total / limit))}
        </span>
        <button
          className="icon-button"
          aria-label="下一页"
          disabled={page * limit >= total}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </div>
  );
}
function FilterBar({
  platform,
  setPlatform,
  q,
  setQ,
  state,
  setState,
  states,
}: {
  platform: string;
  setPlatform: (s: string) => void;
  q: string;
  setQ: (s: string) => void;
  state: string;
  setState: (s: string) => void;
  states: string[];
}) {
  return (
    <div className="filters">
      <div className="chips">
        <button
          className={!platform ? "selected" : ""}
          onClick={() => setPlatform("")}
        >
          全部平台
        </button>
        {Object.entries(names).map(([key, name]) => (
          <button
            className={platform === key ? "selected" : ""}
            key={key}
            onClick={() => setPlatform(key)}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="filter-inputs">
        <label className="search">
          <Search size={15} />
          <input
            aria-label="搜索"
            placeholder="搜索名称、路径或内容"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <select
          aria-label="按状态筛选"
          value={state}
          onChange={(e) => setState(e.target.value)}
        >
          <option value="">全部状态</option>
          {states.map((s) => (
            <option key={s} value={s}>
              {stateNames[s]}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
function Downloads({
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
    `/api/tasks?page=${page}&platform=${platform}&state=${state}&q=${encodeURIComponent(q)}`,
  );
  useEffect(() => setPage(1), [platform, q, state]);
  return (
    <>
      <div className="page-title">
        <div>
          <h1>下载</h1>
          <p>同步任务与机器人下载，共用一套管理界面。</p>
        </div>
        <button className="primary" onClick={add}>
          <Plus size={16} />
          添加链接
        </button>
      </div>
      <div className="tabs">
        <button
          className={tab === "tasks" ? "selected" : ""}
          onClick={() => setTab("tasks")}
        >
          平台任务
        </button>
        <button
          className={tab === "telegram" ? "selected" : ""}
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
          {error && <p className="inline-error">{error}</p>}
          {data?.items.length ? (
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
function Telegram({ act, open }: { act: Act; open: Open }) {
  const { value: data, error } = useData("/api/telegram/api/state", 3000),
    [limit, setLimit] = useState("2"),
    [page, setPage] = useState(1);
  const downloads = useData(
    `/api/telegram/api/downloads/history?page=${page}`,
    3000,
  );
  const bot = data?.bot,
    connected = !!bot?.running && bot?.connection_status === "online",
    current = bot?.active,
    rows = downloads.value?.items || [];
  useEffect(
    () => setLimit(String(bot?.controls.limit_mb ?? 2)),
    [bot?.controls.limit_mb],
  );
  const applyLimit = (enabled: boolean) =>
    act("/api/telegram/api/controls/limit", {
      megabytes_per_second: enabled ? Number(limit) : null,
      limit_mb: Number(limit),
    });
  return (
    <>
      <Panel
        title="机器人与下载控制"
        extra={
          <span className={`connection ${connected ? "online" : ""}`}>
            {connectionNames[bot?.connection_status] || "未连接"}
          </span>
        }
      >
        {error && <div className="notice warning">{error}</div>}
        {!connected && bot?.last_error && (
          <div className="notice warning">{bot.last_error}</div>
        )}
        <p className="muted">机器人自动保持在线；暂停下载时仍可接收命令。</p>
        <div className="telegram-controls">
          <div className="button-group">
            <button onClick={() => act("/api/telegram/api/bot/restart", {})}>
              <RotateCcw size={15} />
              重新连接
            </button>
          </div>
          <div className="button-group">
            <button
              onClick={() =>
                act(
                  `/api/telegram/api/controls/${bot?.controls.paused ? "resume" : "pause"}`,
                  {},
                )
              }
            >
              {bot?.controls.paused ? "恢复下载" : "暂停下载"}
            </button>
            <Switch
              checked={!!bot?.controls.limit_enabled}
              onChange={applyLimit}
              label="下载限速"
              hint={
                bot?.controls.limit_enabled
                  ? `${bot.controls.limit_mb} MB/s`
                  : "不限速"
              }
            />
            <label>
              MB/s
              <input
                className="tiny-input"
                type="number"
                min="1"
                max="10000"
                step="0.5"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                onBlur={() => applyLimit(!!bot?.controls.limit_enabled)}
              />
            </label>
          </div>
        </div>
        {current ? (
          <div className="current-download">
            <div>
              <strong>{current.file_name}</strong>
              <span>
                {current.progress.toFixed(1)}% ·{" "}
                {bytes(current.speed_bytes_per_second)}/s
              </span>
            </div>
            <progress value={current.progress} max={100} />
            <small>
              {bytes(current.downloaded_bytes)} / {bytes(current.total_bytes)} ·
              剩余 {current.eta_seconds ?? "—"} 秒
            </small>
          </div>
        ) : (
          <p className="panel-description">
            等待媒体消息或链接 · 排队 {bot?.queue_size || 0} 个 ·{" "}
            {bot?.controls.speed_limit_text || "不限速"}
          </p>
        )}
      </Panel>
      <Panel
        title="下载记录"
        extra={
          <button
            className="link-button"
            onClick={() => act("/api/telegram/api/downloads/retry-failed", {})}
          >
            重试全部失败
          </button>
        }
      >
        {rows.length ? (
          rows.map((r: any) => (
            <div className="data-row" key={r.id}>
              <button
                className="row-content"
                onClick={() => open("telegram", r)}
              >
                <span className="file-icon">
                  <Download size={18} />
                </span>
                <div>
                  <strong>{r.file_name}</strong>
                  <small>
                    {r.error ||
                      `${bytes(r.size_bytes || r.downloaded_bytes)} · ${stamp(r.updated_at)}`}
                  </small>
                </div>
              </button>
              <Badge state={r.status} />
              <div className="row-actions">
                {["failed", "cancelled", "interrupted"].includes(r.status) && (
                  <button
                    onClick={() =>
                      act(`/api/telegram/api/downloads/${r.id}/retry`, {})
                    }
                  >
                    重试
                  </button>
                )}
                {["queued", "downloading", "paused", "retrying"].includes(
                  r.status,
                ) && (
                  <button
                    onClick={() =>
                      act(`/api/telegram/api/downloads/${r.id}/cancel`, {})
                    }
                  >
                    取消
                  </button>
                )}
              </div>
            </div>
          ))
        ) : (
          <Empty
            title="等待新的 Telegram 媒体"
            text="向机器人发送图片、视频、文件或 t.me 消息链接。"
          />
        )}
        <Pager
          page={page}
          total={downloads.value?.total || 0}
          limit={30}
          onPage={setPage}
        />
      </Panel>
    </>
  );
}
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|webp|gif|bmp|avif|heic|heif)$/i;
const VIDEO_EXT_RE = /\.(mp4|mkv|mov|webm|m4v)$/i;

function pickRecordPreview(row: any) {
  const files: string[] = Array.isArray(row?.files) ? row.files : [];
  const imgIdx = files.findIndex((f) => IMAGE_EXT_RE.test(String(f || "")));
  if (imgIdx >= 0) {
    return {
      kind: "image" as const,
      index: imgIdx,
      count: files.length,
      src: `/api/records/${row.platform}/${encodeURIComponent(row.source_id)}/thumb?index=${imgIdx}&w=480`,
      fallbackSrc: `/api/records/${row.platform}/${encodeURIComponent(row.source_id)}/file?index=${imgIdx}`,
    };
  }
  const vidIdx = files.findIndex((f) => VIDEO_EXT_RE.test(String(f || "")));
  if (vidIdx >= 0) {
    return {
      kind: "video" as const,
      index: vidIdx,
      count: files.length,
      src: `/api/records/${row.platform}/${encodeURIComponent(row.source_id)}/file?index=${vidIdx}#t=0.1`,
      fallbackSrc: "",
    };
  }
  return {
    kind: "none" as const,
    index: -1,
    count: files.length,
    src: "",
    fallbackSrc: "",
  };
}

function RecordThumb({
  preview,
  title,
  platform,
}: {
  preview: ReturnType<typeof pickRecordPreview>;
  title: string;
  platform: string;
}) {
  const [src, setSrc] = useState(preview.src);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setSrc(preview.src);
    setFailed(false);
  }, [preview.src]);
  if (preview.kind === "image" && src && !failed) {
    return (
      <img
        src={src}
        alt={title}
        loading="lazy"
        decoding="async"
        onError={() => {
          if (preview.fallbackSrc && src !== preview.fallbackSrc) {
            setSrc(preview.fallbackSrc);
          } else {
            setFailed(true);
          }
        }}
      />
    );
  }
  if (preview.kind === "video" && src) {
    return <video src={src} muted preload="metadata" playsInline />;
  }
  return (
    <div className="record-thumb-empty">
      <Mark platform={platform} />
      <span>
        {preview.kind === "image"
          ? "预览不可用"
          : preview.count
            ? `${preview.count} 个文件`
            : "无媒体文件"}
      </span>
    </div>
  );
}

function RecordRetryButton({
  row,
  act,
  setConfirmSpec,
}: {
  row: any;
  act: Act;
  setConfirmSpec: (spec: ConfirmSpec | null) => void;
}) {
  if (
    row.state !== "failed" ||
    row.platform === "telegram" ||
    !row.metadata?.url
  ) {
    return null;
  }
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        const meta = row.metadata || {};
        const isLegacyX =
          row.platform === "x" &&
          meta.source_mode !== "direct" &&
          !(Array.isArray(meta.direct_media) && meta.direct_media.length > 0);
        const runRetry = () =>
          act("/api/tasks", {
            platform: row.platform,
            kind: "retry",
            payload: { urls: [meta.url] },
          });
        if (isLegacyX) {
          setConfirmSpec({
            title: "该 X 记录将使用无头浏览器与 Cookie 重试",
            description:
              "这条失败记录来自旧版抓取链路（不含直推媒体清单）。继续重试会在 Docker 中启动 Playwright 无头浏览器并读取本地 x_cookies.txt 访问推文页面。如不想动用服务端 Cookie，建议在 Chrome 打开推文后用油猴脚本直推。",
            primaryLabel: "确认继续重试",
            onPrimary: runRetry,
          });
          return;
        }
        runRetry();
      }}
    >
      重试下载
    </button>
  );
}

function Collection({
  kind,
  act,
  open,
}: {
  kind: "assets" | "records";
  act: Act;
  open: Open;
}) {
  const [platform, setPlatform] = useState(""),
    [state, setState] = useState(""),
    [q, setQ] = useState(""),
    [page, setPage] = useState(1),
    [confirmSpec, setConfirmSpec] = useState<ConfirmSpec | null>(null),
    [view, setView] = useState<"waterfall" | "list">(() => {
      try {
        return localStorage.getItem("nas_records_view") === "list"
          ? "list"
          : "waterfall";
      } catch {
        return "waterfall";
      }
    });
  const toggleView = (next: "waterfall" | "list") => {
    setView(next);
    try {
      localStorage.setItem("nas_records_view", next);
    } catch {}
  };
  const { value: data, error } = useData(
    `/api/${kind}?page=${page}&platform=${platform}&state=${state}&q=${encodeURIComponent(q)}`,
  );
  const status = useData("/api/workspace");
  useEffect(() => setPage(1), [platform, state, q]);
  const workspace = kind === "assets";
  const items: any[] = Array.isArray(data?.items) ? data.items : [];
  return (
    <>
      <div className="page-title">
        <div>
          <h1>{workspace ? "工作区" : "媒体记录"}</h1>
          <p>
            {workspace
              ? "新媒体完成转换和校验后自动入库；此处没有暂停操作。"
              : "独立于同步停止边界，记录每份内容的下载和归档结果。"}
          </p>
        </div>
        {workspace && (
          <span
            className={`health-pill ${status.value?.available ? "online" : ""}`}
          >
            <i />
            {status.value?.available ? "自动处理中" : "不可用时直接入库"}
          </span>
        )}
      </div>
      {workspace && (
        <div className="workspace-savings">
          <strong>
            累计已减少存储占用{" "}
            {((status.value?.saved_bytes_total || 0) / 1_000_000_000).toFixed(
              2,
            )}{" "}
            GB
          </strong>
          <span>从新版处理记录开始累计，入库成功后计入</span>
        </div>
      )}
      {workspace && (
        <div className="workflow-strip">
          <span>
            <Download size={17} />
            下载完成
          </span>
          <ArrowRight size={15} />
          <span>
            <Cpu size={17} />
            HEVC / JPEG 95
          </span>
          <ArrowRight size={15} />
          <span>
            <ShieldCheck size={17} />
            校验与防膨胀
          </span>
          <ArrowRight size={15} />
          <span>
            <FolderOpen size={17} />
            自动入库
          </span>
        </div>
      )}
      <Panel
        title={workspace ? "文件处理列表" : "内容与归档"}
        extra={
          !workspace ? (
            <div className="view-toggle" role="group" aria-label="视图切换">
              <button
                type="button"
                className={view === "waterfall" ? "selected" : ""}
                onClick={() => toggleView("waterfall")}
              >
                <LayoutGrid size={14} />
                瀑布流
              </button>
              <button
                type="button"
                className={view === "list" ? "selected" : ""}
                onClick={() => toggleView("list")}
              >
                <List size={14} />
                列表
              </button>
            </div>
          ) : undefined
        }
      >
        <FilterBar
          {...{ platform, setPlatform, q, setQ, state, setState }}
          states={
            workspace
              ? [
                  "queued",
                  "processing",
                  "publishing",
                  "complete",
                  "failed",
                  "interrupted",
                  "deleted",
                ]
              : ["processing", "complete", "failed"]
          }
        />
        {error && <p className="inline-error">{error}</p>}
        {items.length ? (
          !workspace && view === "waterfall" ? (
            <div className="records-masonry">
              {items.map((r: any) => {
                const meta = r.metadata || {};
                const fileTitle = String(
                  meta.title || meta.author || r.source_id || "",
                );
                const preview = pickRecordPreview(r);
                return (
                  <article
                    className={`record-card ${r.state || ""}`}
                    key={`${r.platform}:${r.source_id}`}
                    onClick={() => open("record", r)}
                  >
                    <div className="record-thumb">
                      <RecordThumb
                        preview={preview}
                        title={fileTitle}
                        platform={r.platform}
                      />
                      <span className="record-corner-left">
                        <Mark platform={r.platform} />
                      </span>
                      <span className="record-corner-right">
                        {preview.kind === "video" && (
                          <span className="record-media-pill">
                            <Film size={11} />
                            视频
                          </span>
                        )}
                        {preview.count > 1 && (
                          <span className="record-media-pill">
                            {preview.count}P
                          </span>
                        )}
                        {r.state !== "complete" && <Badge state={r.state} />}
                      </span>
                    </div>
                    <div className="record-card-body">
                      <strong>{fileTitle}</strong>
                      <div className="record-card-meta">
                        <small>
                          {names[r.platform] || r.platform} · {stamp(r.updated)}
                        </small>
                        <RecordRetryButton
                          row={r}
                          act={act}
                          setConfirmSpec={setConfirmSpec}
                        />
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            items.map((r: any) => {
              const meta = r.metadata || {};
              const files: string[] = Array.isArray(r.files) ? r.files : [];
              const file = workspace
                ? String(r.target || r.source || "")
                    .split(/[\\/]/)
                    .pop() || r.id
                : meta.title || meta.author || r.source_id;
              const preview = !workspace ? pickRecordPreview(r) : null;
              return (
                <div
                  className="data-row"
                  key={r.id || r.platform + ":" + r.source_id}
                >
                  <button
                    className="row-content"
                    onClick={() => open(workspace ? "asset" : "record", r)}
                  >
                    {preview && preview.kind === "image" ? (
                      <div className="record-list-thumb">
                        <RecordThumb
                          preview={preview}
                          title={String(file || "")}
                          platform={r.platform}
                        />
                      </div>
                    ) : (
                      <Mark platform={r.platform} />
                    )}
                    <div>
                      <strong>{file}</strong>
                      <small>
                        {workspace
                          ? r.reason || `${bytes(r.source_bytes)} · 等待处理`
                          : `${names[r.platform] || r.platform} · ${files.length} 个文件 · ${stamp(r.updated)}`}
                      </small>
                      {workspace && r.output_bytes > 0 && (
                        <small>
                          {bytes(r.source_bytes)} → {bytes(r.output_bytes)}
                          {r.output_bytes < r.source_bytes
                            ? ` · 节省 ${((1 - r.output_bytes / r.source_bytes) * 100).toFixed(1)}%`
                            : " · 保留原件"}
                        </small>
                      )}
                    </div>
                  </button>
                  <Badge state={r.state} />
                  {workspace && (
                    <div className="row-actions">
                      {["failed", "interrupted"].includes(r.state) && (
                        <button
                          onClick={() => act(`/api/assets/${r.id}/retry`, {})}
                        >
                          重试
                        </button>
                      )}
                      {["queued", "failed", "interrupted"].includes(r.state) && (
                        <button
                          className="danger-text"
                          onClick={() => open("delete", r)}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  )}
                  {!workspace && (
                    <div className="row-actions">
                      <RecordRetryButton
                        row={r}
                        act={act}
                        setConfirmSpec={setConfirmSpec}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : (
          <Empty
            title={workspace ? "工作区已清空" : "还没有媒体记录"}
            text={
              workspace
                ? "Telegram 与小红书默认进入工作区；其他平台可在设置中开启。"
                : "首次同步建立新内容边界，不扫描历史媒体。"
            }
          />
        )}
        {data && (
          <Pager page={page} total={data.total} limit={30} onPage={setPage} />
        )}
      </Panel>
      <ConfirmDialog spec={confirmSpec} onClose={() => setConfirmSpec(null)} />
    </>
  );
}
function Errors({ act }: { act: Act }) {
  const [page, setPage] = useState(1), [q, setQ] = useState(""), [platform, setPlatform] = useState("");
  const { value: data, error } = useData(`/api/errors?page=${page}&platform=${platform}&q=${encodeURIComponent(q)}`);
  useEffect(() => setPage(1), [q, platform]);
  useEffect(() => {
    if (data && page > 1 && !data.items.length) setPage(page - 1);
  }, [data, page]);
  return <>
    <div className="page-title"><div><h1>错误列表</h1>
      <p>集中查看五个平台的下载错误。X 仅收录重试 3 轮后仍失败的内容；其他平台保留原有重试策略。</p>
    </div></div>
    <Panel title={`${names[platform] || "全部平台"}下载错误${data ? ` · ${data.total}` : ""}`}>
      <div className="filters">
        <div className="chips">
          {[["", "全部平台"], ...Object.entries(names)].map(([key, name]) => (
            <button className={platform === key ? "selected" : ""} key={key} onClick={() => setPlatform(key)}>{name}</button>
          ))}
        </div>
        <input aria-label="搜索错误链接" placeholder="搜索链接、名称或失败原因" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      {error && <p className="inline-error">{error}</p>}
      {data?.items.map((row: any) => {
        const raw = row.metadata.url || "";
        const url = /^https?:\/\//i.test(raw) ? raw : row.platform === "x" ? `https://x.com/i/web/status/${encodeURIComponent(row.source_id)}` : "";
        return <div className="data-row error-row" key={`${row.platform}:${row.source_id}`}>
          <div className="row-content"><Mark platform={row.platform} /><div>
            {url ? <a href={url} target="_blank" rel="noopener noreferrer">{url} <ArrowUpRight size={14} /></a> : <strong>{row.metadata.title || `${names[row.platform]} · ${row.source_id}`}</strong>}
            <small>{names[row.platform]}{row.metadata.attempts ? ` · 已尝试 ${row.metadata.attempts} 次` : ""} · {stamp(row.updated)}</small>
            <small>{row.metadata.error || "未能下载媒体"}</small>
          </div></div>
          <div className="row-actions"><button className="danger-text" onClick={() => act(`/api/errors/${row.platform}/${encodeURIComponent(row.source_id)}`, {}, "DELETE")}>隐藏</button></div>
        </div>;
      })}
      {data && !data.items.length && <Empty title="没有待处理的下载错误" text="隐藏仅移除列表条目，保留媒体文件和下载记录。" />}
      <div className="panel-footer">隐藏不删除文件；其他平台仍按原设置重试，X 已达到上限的内容保持停止自动重试。</div>
      {data && <Pager page={page} total={data.total} limit={30} onPage={setPage} />}
    </Panel>
  </>;
}
function Logs() {
  const [platform, setPlatform] = useState(""),
    [q, setQ] = useState(""),
    [full, setFull] = useState(false),
    [page, setPage] = useState(1);
  const prefs = useData("/api/settings", 30000),
    limit = full ? 100 : prefs.value?.log_preview_lines || 30;
  const { value: data, error } = useData(
    `/api/logs?page=${page}&limit=${limit}&platform=${platform}&q=${encodeURIComponent(q)}`,
  );
  useEffect(() => setPage(1), [platform, q, full]);
  return (
    <>
      <div className="page-title">
        <div>
          <h1>日志</h1>
          <p>默认仅显示最近 {limit} 行。全部记录按页查看或下载排查。</p>
        </div>
        <a
          className="button"
          href={`/api/logs/export/all?platform=${platform}&q=${encodeURIComponent(q)}`}
        >
          <Download size={16} />
          下载全部日志
        </a>
      </div>
      <Panel
        title={full ? "全部日志" : "最近日志"}
        extra={
          <button className="link-button" onClick={() => setFull(!full)}>
            {full ? "返回短预览" : "查看全部记录"} <ArrowRight size={14} />
          </button>
        }
      >
        <div className="filters">
          <select
            aria-label="日志平台"
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
          >
            <option value="">全部平台</option>
            {Object.entries(names).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
            <option value="system">系统</option>
          </select>
          <label className="search">
            <Search size={15} />
            <input
              placeholder="搜索日志内容"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>
        {error && <p className="inline-error">{error}</p>}
        <div className="log-view">
          {data?.items.length ? (
            [...data.items].reverse().map((r: any) => (
              <div className={`log-line ${r.level}`} key={r.id}>
                <time>{stamp(r.created)}</time>
                <span className="log-platform">
                  {names[r.platform] || r.platform}
                </span>
                <code>{r.message}</code>
              </div>
            ))
          ) : (
            <Empty title="暂无日志" text="任务运行和服务异常会保留在这里。" />
          )}
        </div>
        {full && data && (
          <Pager
            page={page}
            total={data.total}
            limit={limit}
            onPage={setPage}
          />
        )}
      </Panel>
    </>
  );
}

function Field({
  spec,
  value,
  onChange,
}: {
  spec: Spec;
  value: any;
  onChange: (v: any) => void;
}) {
  if (spec.type === "boolean")
    return (
      <Switch
        label={spec.label}
        hint={spec.hint}
        checked={!!value}
        onChange={onChange}
      />
    );
  return (
    <label className="field">
      <span>{spec.label}</span>
      {spec.type === "list" ? (
        <textarea
          rows={3}
          value={Array.isArray(value) ? value.join("\n") : value || ""}
          onChange={(e) => onChange(e.target.value.split("\n").filter(Boolean))}
        />
      ) : (
        <input
          type={
            spec.type === "password"
              ? "password"
              : spec.type === "number"
                ? "number"
                : "text"
          }
          autoComplete={spec.type === "password" ? "new-password" : undefined}
          value={value ?? ""}
          step={spec.type === "number" ? "any" : undefined}
          onChange={(e) =>
            onChange(
              spec.type === "number"
                ? e.target.value === ""
                  ? ""
                  : Number(e.target.value)
                : e.target.value,
            )
          }
        />
      )}
      <small>{spec.hint}</small>
    </label>
  );
}
function PushTokenCard({
  compact = false,
  act,
}: {
  compact?: boolean;
  act?: Act;
}) {
  const [token, setToken] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [copyLabel, setCopyLabel] = useState("复制 Token");

  async function revealOrLoad() {
    if (!token) {
      const res = await api("/api/browser-push/token");
      setToken(res.token || "");
    }
    setRevealed(true);
  }

  async function copyToken() {
    try {
      let current = token;
      if (!current) {
        const res = await api("/api/browser-push/token");
        current = res.token || "";
        setToken(current);
      }
      if (navigator.clipboard) await navigator.clipboard.writeText(current);
      else {
        const field = document.createElement("textarea");
        field.value = current;
        field.style.position = "fixed";
        field.style.opacity = "0";
        document.body.append(field);
        field.select();
        try {
          if (!document.execCommand("copy")) throw new Error("copy");
        } finally {
          field.remove();
        }
      }
      setCopyLabel("已复制");
      window.setTimeout(() => setCopyLabel("复制 Token"), 2500);
    } catch {
      setCopyLabel("复制失败");
    }
  }

  async function rotateToken() {
    if (
      !window.confirm(
        "轮换后旧 Token 将立即失效（并返回 401），需同步更新 Chrome ScriptCat 脚本设置里的授权 Token。确认轮换吗？",
      )
    ) {
      return;
    }
    const res = act
      ? await act("/api/browser-push/token/rotate", {})
      : await api("/api/browser-push/token/rotate", {});
    if (res?.token) {
      setToken(res.token);
      setRevealed(true);
    }
  }

  return (
    <Panel
      title="Chrome 脚本推送授权 (X-NAS-Submit-Token)"
      extra={
        <div className="button-group">
          <button onClick={() => (revealed ? setRevealed(false) : revealOrLoad())}>
            {revealed ? <EyeOff size={15} /> : <Eye size={15} />}
            {revealed ? "隐藏" : "显示 Token"}
          </button>
          <button onClick={copyToken}>
            <Copy size={15} />
            {copyLabel}
          </button>
          {!compact && (
            <button onClick={rotateToken}>
              <KeyRound size={15} />
              轮换 Token
            </button>
          )}
        </div>
      }
    >
      <p className="panel-description">
        无论管理页是否开启密码，浏览器推送接口均强制校验{" "}
        <code>X-NAS-Submit-Token</code>。请在 Chrome 的「X 浏览器直推工作台」与「小红书 NAS 下载工作台」填写同一份 Token。
      </p>
      {token && (
        <div className="oauth-row">
          <input
            aria-label="浏览器推送授权 Token"
            type={revealed ? "text" : "password"}
            readOnly
            value={token}
          />
          <button onClick={copyToken}>{copyLabel}</button>
        </div>
      )}
      {!compact && (
        <div className="endpoint-grid">
          <div className="endpoint-chip">
            <strong>X 直推接口（Quote 方案 A）</strong>
            <code>POST /api/x/direct</code>
          </div>
          <div className="endpoint-chip">
            <strong>X 状态对账与基线</strong>
            <code>POST /api/x/reconcile · /api/x/baseline</code>
          </div>
          <div className="endpoint-chip">
            <strong>小红书增量接口</strong>
            <code>POST /api/xhs/links</code>
          </div>
          <div className="endpoint-chip">
            <strong>心跳与异常上报</strong>
            <code>POST /api/browser-push/report</code>
          </div>
        </div>
      )}
    </Panel>
  );
}
function BrowserPush() {
  return <PushTokenCard compact />;
}
function BrowserPushCenter({
  initial,
  act,
  open,
}: {
  initial: string;
  act: Act;
  open: Open;
}) {
  const [platform, setPlatform] = useState(
    initial === "x" || initial === "xhs" ? initial : "",
  );
  const [page, setPage] = useState(1);
  const query = `/api/browser-push/status?page=${page}&limit=20${
    platform ? `&platform=${encodeURIComponent(platform)}` : ""
  }`;
  const { value: data, error } = useData(query, 5000);
  const summary = data?.summary || {};
  const history = data?.history || { items: [], total: 0, limit: 20 };

  return (
    <>
      <div className="page-title">
        <div>
          <h1>浏览器推送监控</h1>
          <p>
            实时查看 Chrome ScriptCat 向 NAS 上报的每次推送、每日例行无新增检查、401 授权错误及下游任务执行情况。
          </p>
        </div>
        <button onClick={refresh}>
          <RefreshCw size={15} />
          立即刷新
        </button>
      </div>
      {error && <div className="notice warning">{error}</div>}
      <div className="push-summary-grid">
        <PushPlatformCard
          platform="x"
          summary={summary.x}
          open={open}
          baselineCount={data?.x_baseline_count}
        />
        <PushPlatformCard platform="xhs" summary={summary.xhs} open={open} />
      </div>
      <PushTokenCard act={act} />
      <Panel
        title="Chrome → NAS 推送历史流水"
        extra={
          <div className="filter-pills">
            {[
              ["", "全部平台"],
              ["x", "仅看 X"],
              ["xhs", "仅看小红书"],
            ].map(([val, label]) => (
              <button
                key={val || "all"}
                className={platform === val ? "active" : ""}
                onClick={() => {
                  setPlatform(val);
                  setPage(1);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        {!data ? (
          <div className="loading">正在读取浏览器推送记录…</div>
        ) : history.items.length ? (
          <div className="push-history-list">
            {history.items.map((row: any) => (
              <div className="push-history-row" key={row.id}>
                <Mark platform={row.platform} />
                <div className="push-history-main">
                  <div className="push-history-top">
                    <strong>{names[row.platform] || row.platform}</strong>
                    <span className="chip">
                      {pushSourceNames[row.source_mode] || row.source_mode}
                    </span>
                    <PushBadge status={row.status} />
                    {row.account && (
                      <span className="muted-text">账号 {row.account}</span>
                    )}
                    <span className="muted-text push-time">
                      {stamp(row.created)}
                      {row.client_ip ? ` · ${row.client_ip}` : ""}
                    </span>
                  </div>
                  <div className="push-history-detail">
                    <span>
                      发现 {row.discovered || 0} · 提交 {row.submitted || 0} · 新入队{" "}
                      {row.accepted || 0} · 重复跳过 {row.skipped || 0}
                      {row.unresolvable ? ` · 无直链 ${row.unresolvable}` : ""}
                    </span>
                    {row.message && (
                      <span
                        className={
                          row.status === "error" || row.status === "auth_error"
                            ? "text-danger"
                            : "muted-text"
                        }
                      >
                        {row.message}
                      </span>
                    )}
                  </div>
                </div>
                <div className="push-history-actions">
                  {row.task_id ? (
                    <button
                      onClick={() =>
                        open("task", {
                          id: row.task_id,
                          platform: row.platform,
                          kind: row.platform === "x" ? "direct" : "links",
                          state: row.task_state || "queued",
                        })
                      }
                    >
                      <Badge state={row.task_state || "queued"} />
                      <span>查看下载任务</span>
                    </button>
                  ) : (
                    <span className="muted-text">无下游任务</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Empty
            title="暂无浏览器推送流水"
            text="在 Chrome 触发一次同步、测试连接，或等待每日定时执行后即可在此查看。"
          />
        )}
        <Pager
          page={page}
          total={history.total}
          limit={history.limit || 20}
          onPage={setPage}
        />
      </Panel>
    </>
  );
}
function Notifications({ act }: { act: Act }) {
  const { value: data, error } = useData("/api/notifications", 30000);
  const [enabled, setEnabled] = useState(false), [url, setUrl] = useState("");
  useEffect(() => {
    if (data) setEnabled(data.enabled);
  }, [data?.enabled]);
  return <Panel title="Bark 异常通知">
    {error && <p className="inline-error">{error}</p>}
    <Switch label="启用低频异常汇总" checked={enabled} onChange={setEnabled}
      hint="异常持续至少 10 分钟才通知；全天最多 1 条，同一故障至少间隔 72 小时。" />
    <Field spec={{ key: "bark_url", label: data?.configured ? "更换 Bark 地址（已配置）" : "Bark 推送地址", type: "password", hint: "填写 https://api.day.app/密钥/；留空保留现有地址，保存后不回显。" }} value={url} onChange={setUrl} />
    <p className="panel-description">静默推送，仅汇总新增未处理错误、连续执行失败、服务断连和磁盘空间不足；成功与恢复不单独通知。通知不含作品链接、文件名或凭证。</p>
    {data?.last_error && <p className="inline-error">{data.last_error}</p>}
    <div className="panel-footer notification-footer">
      <span>最近推送 {stamp(data?.last_sent)}</span>
      <button className="link-button" disabled={!data} onClick={async () => {
        if (await act("/api/notifications", { enabled, ...(url ? { url } : {}) }, "PATCH")) setUrl("");
      }}>保存通知设置</button>
    </div>
  </Panel>;
}
function Settings({
  initial,
  act,
  go,
}: {
  initial: string;
  act: Act;
  go: (s: string) => void;
}) {
  const [tab, setTab] = useState(initial || "telegram");
  const prefs = useData("/api/settings", 30000);
  const config = useData(
    "/api/platforms/" + (names[tab] ? tab : "telegram") + "/settings",
    30000,
  );
  const [draft, setDraft] = useState<Record<string, any>>({}),
    [savedDraftJson, setSavedDraftJson] = useState(""),
    [preferences, setPreferences] = useState<any>(null),
    [savedPrefsJson, setSavedPrefsJson] = useState(""),
    [credential, setCredential] = useState(""),
    [password, setPassword] = useState(""),
    [callback, setCallback] = useState(""),
    [testUrl, setTestUrl] = useState(""),
    [confirmSpec, setConfirmSpec] = useState<ConfirmSpec | null>(null);
  useEffect(() => {
    if (prefs.value) {
      const cloned = structuredClone(prefs.value);
      setPreferences(cloned);
      setSavedPrefsJson(JSON.stringify(cloned));
    }
  }, [JSON.stringify(prefs.value)]);
  useEffect(() => {
    setCredential("");
    if (config.value) {
      const fields = { ...config.value.fields };
      Object.values(definitions[tab] || {})
        .flat()
        .forEach((s) => {
          if (fields[s.key] === undefined)
            fields[s.key] =
              s.value ??
              (s.type === "boolean" ? false : s.type === "list" ? [] : "");
        });
      setDraft(fields);
      setSavedDraftJson(JSON.stringify(fields));
    }
  }, [JSON.stringify(config.value?.fields), tab]);
  const fieldChange = (key: string, v: any) =>
    setDraft((d) => ({ ...d, [key]: v }));
  const prefChange = (key: string, v: any) =>
    setPreferences((p: any) => ({ ...p, [key]: v }));
  const dirty = Boolean(
    credential ||
      password ||
      (preferences &&
        savedPrefsJson &&
        JSON.stringify(preferences) !== savedPrefsJson) ||
      (config.value &&
        savedDraftJson &&
        JSON.stringify(draft) !== savedDraftJson),
  );
  function resetChanges() {
    if (savedPrefsJson) setPreferences(JSON.parse(savedPrefsJson));
    if (savedDraftJson) setDraft(JSON.parse(savedDraftJson));
    setCredential("");
    setPassword("");
  }
  async function save() {
    if (tab === "general") {
      const result = await act(
        "/api/settings",
        { ...preferences, password },
        "PATCH",
      );
      if (result) {
        setPassword("");
        setSavedPrefsJson(JSON.stringify(preferences));
      }
      return;
    }
    const values = Object.fromEntries(
      Object.entries(draft).filter(
        ([k, v]) =>
          !k.endsWith("_set") &&
          !hidden.test(k) &&
          (!["api_hash", "bot_token"].includes(k) || !!v),
      ),
    );
    if (tab === "telegram")
      for (const key of ["allowed_user_ids", "admin_user_ids"])
        values[key] = (values[key] || []).map(Number);
    const saved = await act(
      "/api/platforms/" + tab + "/settings",
      { fields: values, credential },
      "PATCH",
    );
    if (!saved) return;
    await act(
      "/api/settings",
      {
        workspace: preferences.workspace,
        max_minutes: preferences.max_minutes,
        schedule: preferences.schedule,
      },
      "PATCH",
    );
    setCredential("");
    setSavedPrefsJson(JSON.stringify(preferences));
    setSavedDraftJson(JSON.stringify(draft));
  }
  const known = new Set(
    Object.values(definitions[tab] || {})
      .flat()
      .map((s) => s.key),
  );
  const advanced = Object.entries(draft).filter(
    ([k]) =>
      !known.has(k) &&
      !k.endsWith("_set") &&
      !hidden.test(k) &&
      ![
        "jobs",
        "api_hash",
        "bot_token",
        "admin_password_hash",
        "cookie",
        "upstream.cookie",
      ].includes(k),
  );
  return (
    <>
      <div className="page-title">
        <div>
          <h1>平台与设置</h1>
          <p>账号、下载行为、浏览器直推和归档策略都在这里管理。</p>
        </div>
        <div className="button-group">
          <span className={`dirty-pill ${dirty ? "dirty" : ""}`}>
            {dirty ? "有未保存修改" : "设置已同步"}
          </span>
          {dirty && (
            <button onClick={resetChanges}>
              <RotateCcw size={15} />
              还原
            </button>
          )}
          <button
            className="primary"
            onClick={save}
            disabled={!preferences || !config.value}
          >
            <Check size={16} />
            保存设置
          </button>
        </div>
      </div>
      <div className="settings-layout">
        <aside className="settings-nav">
          {Object.entries(names).map(([k, v]) => (
            <button
              className={tab === k ? "selected" : ""}
              key={k}
              onClick={() => setTab(k)}
            >
              <Mark platform={k} />
              {v}
            </button>
          ))}
          <button
            className={tab === "general" ? "selected" : ""}
            onClick={() => setTab("general")}
          >
            <SlidersHorizontal size={19} />
            通用设置
          </button>
        </aside>
        <div className="settings-main">
          {(config.error || prefs.error) && (
            <div className="notice warning">{config.error || prefs.error}</div>
          )}
          {preferences && tab === "general" ? (
            <>
              <Panel title="登录与访问">
                {preferences.auth_required ? (
                  <p>部署配置要求密码登录。</p>
                ) : (
                  <Switch
                    label="启用密码登录"
                    hint="设置密码后可开启单用户登录。"
                    checked={preferences.auth_enabled}
                    onChange={(v) => prefChange("auth_enabled", v)}
                  />
                )}
                <Field
                  spec={{
                    key: "password",
                    label: prefs.value.password_set ? "修改密码" : "设置密码",
                    type: "password",
                    hint: "留空保留现有密码；密码只保存加盐摘要",
                  }}
                  value={password}
                  onChange={setPassword}
                />
              </Panel>
              <BrowserPush />
              <Notifications act={act} />
              <Panel title="日志预览">
                <Field
                  spec={{
                    key: "log_preview_lines",
                    label: "默认显示行数",
                    type: "number",
                    hint: "5–100 行；全部日志始终可以分页和下载",
                  }}
                  value={preferences.log_preview_lines}
                  onChange={(v) => prefChange("log_preview_lines", v)}
                />
              </Panel>
              <Panel title="工作区策略">
                <dl className="policy-list">
                  <div>
                    <dt>视频</dt>
                    <dd>N95 核显 HEVC · 高画质 · 不改变分辨率与帧率</dd>
                  </div>
                  <div>
                    <dt>图片</dt>
                    <dd>PNG → JPEG 质量 95；透明 PNG 保留</dd>
                  </div>
                  <div>
                    <dt>防膨胀</dt>
                    <dd>转换后不更小，则保留原件</dd>
                  </div>
                  <div>
                    <dt>失败</dt>
                    <dd>自动重试一次，仍失败则入库有效原件</dd>
                  </div>
                  <div>
                    <dt>检查</dt>
                    <dd>视频封装、流信息与首尾短片段；不做全长解码</dd>
                  </div>
                  <div>
                    <dt>负载</dt>
                    <dd>单任务、半速输入、低进程与磁盘优先级</dd>
                  </div>
                  <div>
                    <dt>删除原件</dt>
                    <dd>归档与记录确认后删除</dd>
                  </div>
                </dl>
              </Panel>
              <div className="save-bar">
                <span>登录和日志设置保存后生效。</span>
                <button className="primary" onClick={save}>
                  <Check size={16} />
                  保存设置
                </button>
              </div>
            </>
          ) : preferences && config.value && names[tab] ? (
            <>
              {(tab === "x" || tab === "xhs") && (
                <div className="callout-banner">
                  <Radio size={18} />
                  <div>
                    <strong>
                      {tab === "x"
                        ? "当前主推：Chrome ScriptCat 浏览器直推（Quote 方案 A + 每日一次）"
                        : "当前主推：Chrome ScriptCat 浏览器增量直推（点赞 / 收藏）"}
                    </strong>
                    <p>
                      无需导出 Cookie 到 NAS。浏览器捕获真实媒体与作品链接后直推入库，NAS
                      后台无感下载。
                    </p>
                  </div>
                  <button onClick={() => go(`push:${tab}`)}>
                    查看推送状态与 Token <ArrowRight size={14} />
                  </button>
                </div>
              )}
              <Panel title={names[tab] + " · 处理方式"}>
                <Switch
                  label="通过工作区处理新媒体"
                  hint="不可用时直接入库。此开关不扫描或转换历史文件。"
                  checked={preferences.workspace[tab]}
                  onChange={(v) =>
                    prefChange("workspace", {
                      ...preferences.workspace,
                      [tab]: v,
                    })
                  }
                />
                {preferences.max_minutes[tab] !== undefined && (
                  <Field
                    spec={{
                      key: "max",
                      label: "单次最大运行时长（分钟）",
                      type: "number",
                      hint: "1–1440 分钟。达到上限会标记本次未完成，可重试。",
                    }}
                    value={preferences.max_minutes[tab]}
                    onChange={(v) =>
                      prefChange("max_minutes", {
                        ...preferences.max_minutes,
                        [tab]: v,
                      })
                    }
                  />
                )}
                {preferences.schedule[tab] && (
                  <>
                    <Switch
                      label={
                        tab === "x"
                          ? "旧版 NAS 定时抓取（Cookie 直推模式建议关闭）"
                          : "定时增量同步"
                      }
                      checked={preferences.schedule[tab].enabled}
                      onChange={(v) => {
                        const applyToggle = (nextVal: boolean) =>
                          prefChange("schedule", {
                            ...preferences.schedule,
                            [tab]: { ...preferences.schedule[tab], enabled: nextVal },
                          });
                        if (tab === "x" && v && !preferences.schedule[tab].enabled) {
                          setConfirmSpec({
                            title: "开启旧版 X 定时抓取？",
                            description:
                              "开启并保存后，Docker 后台会按周期启动 Playwright 无头浏览器，读取本地 x_cookies.txt 访问 X 点赞页，并调用 yt-dlp / gallery-dl（携带 Cookie）下载及重试旧失败记录。如平时使用 Chrome 脚本直推，建议保持关闭。",
                            primaryLabel: "确认开启",
                            onPrimary: () => applyToggle(true),
                          });
                          return;
                        }
                        applyToggle(v);
                      }}
                    />
                    <Field
                      spec={{
                        key: "hours",
                        label: "同步间隔（小时）",
                        type: "number",
                      }}
                      value={preferences.schedule[tab].hours}
                      onChange={(v) =>
                        prefChange("schedule", {
                          ...preferences.schedule,
                          [tab]: { ...preferences.schedule[tab], hours: v },
                        })
                      }
                    />
                  </>
                )}
              </Panel>
              {tab !== "telegram" &&
                (tab === "x" || tab === "xhs" ? (
                  <details className="legacy-collapse">
                    <summary>
                      备用 / 历史方式：账号 Cookie 凭证（使用 Chrome 直推时无需配置）
                    </summary>
                    <Panel title="备用 Cookie 凭证">
                      <div className="credential-status">
                        <ShieldCheck size={17} />
                        {config.value.credential_set
                          ? "已保存备用凭证"
                          : "未保存 Cookie（正常 · 直推模式下无需配置）"}
                      </div>
                      <label className="field">
                        <span>Cookie</span>
                        <textarea
                          rows={3}
                          spellCheck={false}
                          value={credential}
                          onChange={(e) => setCredential(e.target.value)}
                          placeholder="仅排查旧链路时填写；留空保持不变"
                        />
                        <small>支持浏览器导出的 Cookie；保存后仅用于兼容回退。</small>
                      </label>
                      {tab === "x" && (
                        <div className="oauth-row">
                          <input
                            aria-label="X 测试推文链接"
                            placeholder="填写一条可访问的推文链接"
                            value={testUrl}
                            onChange={(e) => setTestUrl(e.target.value)}
                          />
                          <button
                            disabled={!testUrl}
                            onClick={() =>
                              setConfirmSpec({
                                title: "确认执行 X Cookie 测试？",
                                description:
                                  "该操作会读取服务端保存的 x_cookies.txt，并调用 yt-dlp --simulate 向 X 发送带 Cookie 的测试请求（不启动无头浏览器）。确定要继续吗？",
                                primaryLabel: "确认测试",
                                onPrimary: () =>
                                  act("/api/tasks", {
                                    platform: "x",
                                    kind: "test",
                                    payload: { url: testUrl },
                                  }),
                              })
                            }
                          >
                            测试 Cookie
                          </button>
                        </div>
                      )}
                    </Panel>
                  </details>
                ) : (
                  <Panel title="账号凭证">
                    <div className="credential-status">
                      <ShieldCheck size={17} />
                      {config.value.credential_set
                        ? "已保存凭证"
                        : "尚未保存凭证"}
                    </div>
                    <label className="field">
                      <span>{tab === "pixiv" ? "Refresh Token" : "Cookie"}</span>
                      <textarea
                        rows={3}
                        spellCheck={false}
                        value={credential}
                        onChange={(e) => setCredential(e.target.value)}
                        placeholder="留空保留现有凭证；已保存的内容不会回显"
                      />
                      <small>
                        {tab === "pixiv"
                          ? "可粘贴已有 Refresh Token，也可使用下方登录流程。"
                          : "支持浏览器导出的 Cookie；保存后用于下一次任务。"}
                      </small>
                    </label>
                    <div className="button-group">
                      {tab === "pixiv" && (
                        <button
                          onClick={() =>
                            act("/api/tasks", {
                              platform: "pixiv",
                              kind: "oauth-start",
                            })
                          }
                        >
                          生成 Pixiv 登录链接
                        </button>
                      )}
                      {["pixiv", "douyin"].includes(tab) && (
                        <button
                          onClick={() =>
                            act("/api/tasks", { platform: tab, kind: "test" })
                          }
                        >
                          测试连接
                        </button>
                      )}
                    </div>
                    {tab === "pixiv" && (
                      <div className="oauth-row">
                        <input
                          aria-label="Pixiv 授权回调"
                          placeholder="粘贴登录后的 callback URL 或 code"
                          value={callback}
                          onChange={(e) => setCallback(e.target.value)}
                        />
                        <button
                          disabled={!callback}
                          onClick={() =>
                            act("/api/tasks", {
                              platform: tab,
                              kind: "oauth-finish",
                              payload: { callback },
                            })
                          }
                        >
                          完成授权
                        </button>
                        <small>
                          生成后的登录链接在下载页的授权任务详情里查看。
                        </small>
                      </div>
                    )}
                  </Panel>
                ))}
              {tab === "douyin" && (
                <Panel title="同步来源">
                  <p className="panel-description">
                    每个来源单独记录同步边界。默认不回查历史。
                  </p>
                  {(draft.jobs || []).map((j: any, i: number) => (
                    <div className="source-row" key={i}>
                      <input
                        aria-label="来源名称"
                        placeholder="名称"
                        value={j.name || ""}
                        onChange={(e) =>
                          fieldChange(
                            "jobs",
                            draft.jobs.map((v: any, n: number) =>
                              n === i ? { ...v, name: e.target.value } : v,
                            ),
                          )
                        }
                      />
                      <select
                        aria-label="抖音同步模式"
                        value={j.mode}
                        onChange={(e) =>
                          fieldChange(
                            "jobs",
                            draft.jobs.map((v: any, n: number) =>
                              n === i ? { ...v, mode: e.target.value } : v,
                            ),
                          )
                        }
                      >
                        {[
                          "like",
                          "collection",
                          "post",
                          "mix",
                          "collects",
                          "live",
                        ].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                      <input
                        aria-label="来源地址"
                        placeholder="抖音来源地址"
                        value={j.url || ""}
                        onChange={(e) =>
                          fieldChange(
                            "jobs",
                            draft.jobs.map((v: any, n: number) =>
                              n === i ? { ...v, url: e.target.value } : v,
                            ),
                          )
                        }
                      />
                      <label>
                        <input
                          type="checkbox"
                          checked={j.enabled !== false}
                          onChange={(e) =>
                            fieldChange(
                              "jobs",
                              draft.jobs.map((v: any, n: number) =>
                                n === i
                                  ? { ...v, enabled: e.target.checked }
                                  : v,
                              ),
                            )
                          }
                        />
                        启用
                      </label>
                      <button
                        className="icon-button"
                        aria-label="移除来源"
                        onClick={() =>
                          fieldChange(
                            "jobs",
                            draft.jobs.filter((_: any, n: number) => n !== i),
                          )
                        }
                      >
                        <Close size={16} />
                      </button>
                    </div>
                  ))}
                  <button
                    className="button"
                    onClick={() =>
                      fieldChange("jobs", [
                        ...(draft.jobs || []),
                        {
                          name: "新来源",
                          mode: "like",
                          url: "",
                          enabled: true,
                        },
                      ])
                    }
                  >
                    <Plus size={15} />
                    添加来源
                  </button>
                </Panel>
              )}
              {Object.entries(definitions[tab] || {}).map(([group, specs]) => (
                <Panel key={group} title={group}>
                  <div className="fields-grid">
                    {specs.map((s) => (
                      <Field
                        key={s.key}
                        spec={{
                          ...s,
                          hint:
                            s.type === "password" && draft[s.key + "_set"]
                              ? "已保存，留空保留现有值"
                              : s.hint,
                        }}
                        value={draft[s.key]}
                        onChange={(v) => fieldChange(s.key, v)}
                      />
                    ))}
                  </div>
                </Panel>
              ))}
              {!!advanced.length && (
                <details className="advanced">
                  <summary>高级下载参数与目录</summary>
                  <p className="panel-description">
                    同页管理较少使用的参数；内部 Web 服务和旧的停止条件已移除。
                  </p>
                  <div className="fields-grid">
                    {advanced.map(([k, v]) => (
                      <Field
                        key={k}
                        spec={{
                          key: k,
                          label: k,
                          type:
                            typeof v === "boolean"
                              ? "boolean"
                              : typeof v === "number"
                                ? "number"
                                : Array.isArray(v)
                                  ? "list"
                                  : "text",
                        }}
                        value={
                          typeof v === "object" && !Array.isArray(v)
                            ? JSON.stringify(v)
                            : v
                        }
                        onChange={(n) => fieldChange(k, n)}
                      />
                    ))}
                  </div>
                </details>
              )}
              <div className="save-bar">
                <span>更改在保存后生效；已运行任务使用启动时的设置。</span>
                <button className="primary" onClick={save}>
                  <Check size={16} />
                  保存设置
                </button>
              </div>
            </>
          ) : (
            <div className="loading">正在读取设置…</div>
          )}
        </div>
      </div>
      <ConfirmDialog spec={confirmSpec} onClose={() => setConfirmSpec(null)} />
    </>
  );
}
function Drawer({
  selection,
  close,
  act,
}: {
  selection: { kind: string; row: any } | null;
  close: () => void;
  act: Act;
}) {
  const live = useData(
    selection && ["asset", "task"].includes(selection.kind)
      ? `/api/detail/${selection.kind === "asset" ? "assets" : "tasks"}/${selection.row.id}`
      : null,
  );
  if (!selection) return null;
  const { kind } = selection;
  const row = live.value || selection.row;
  const title =
    kind === "task"
      ? names[row.platform] + " · " + kinds[row.kind]
      : row.file_name ||
        row.metadata?.title ||
        row.target?.split(/[\\/]/).pop() ||
        row.source_id;
  const mediaUrl =
    kind === "asset"
      ? `/api/assets/${row.id}/file`
      : kind === "record" && Array.isArray(row.files) && row.files.length
        ? `/api/records/${row.platform}/${encodeURIComponent(row.source_id)}/file`
        : kind === "telegram" && row.url
          ? row.url.replace(/^\/telegram\//, "/api/telegram/")
          : null;
  const path =
    kind === "asset"
      ? row.target
      : kind === "record"
        ? row.files?.[0] || ""
        : row.file_name || "";
  const video = /\.(mp4|mkv|mov|webm|m4v)$/i.test(path || ""),
    image = /\.(jpg|jpeg|png|webp|gif)$/i.test(path || "");
  return (
    <Modal className="drawer" label="记录详情" onDismiss={close} dismissOnBackdrop>
      <div className="drawer-heading">
        <span>{kind === "delete" ? "删除工作区文件" : "详情"}</span>
        <button className="icon-button" aria-label="关闭详情" onClick={close}>
          <Close size={20} />
        </button>
      </div>
      <div className="drawer-body">
        <h2>{title}</h2>
        {kind === "delete" ? (
          <>
            <p>
              删除此文件及其工作区记录，下载记录会标记为已丢弃。此操作无法恢复。
            </p>
            <button
              className="danger"
              onClick={async () => {
                if (await act(`/api/assets/${row.id}/delete`, {})) close();
              }}
            >
              确认删除
            </button>
          </>
        ) : (
          <>
            <Badge state={kind === "task" ? taskOutcome(row).state : row.state || row.status} />
            {mediaUrl && (
              <div className="media-preview">
                {video ? (
                  <video controls preload="metadata" src={mediaUrl} />
                ) : image ? (
                  <img src={mediaUrl} alt={title} />
                ) : (
                  <a
                    className="button"
                    href={mediaUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    打开文件 <ArrowUpRight size={15} />
                  </a>
                )}
              </div>
            )}
            <dl className="detail-list">
              {[
                ["时间", stamp(row.created || row.created_at || row.updated)],
                ["平台", names[row.platform] || "Telegram"],
                ["说明", row.reason || row.error || row.metadata?.error],
                ["原大小", bytes(row.source_bytes || row.total_bytes)],
                ["入库大小", bytes(row.output_bytes || row.size_bytes)],
                ["来源", row.source || row.metadata?.url],
                ["归档", row.target || row.path],
              ]
                .filter(([, v]) => v && v !== "—")
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
            </dl>
            {row.result?.url && (
              <a
                className="primary button"
                href={row.result.url}
                target="_blank"
                rel="noreferrer"
              >
                打开 Pixiv 授权页面 <ArrowUpRight size={15} />
              </a>
            )}
            {!!row.files?.length && (
              <Panel title="文件列表">
                {row.files.map((file: string, index: number) => (
                  <a
                    className="file-link"
                    key={file}
                    href={`/api/records/${row.platform}/${encodeURIComponent(row.source_id)}/file?index=${index}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <FolderOpen size={15} />
                    {file.split(/[\\/]/).pop()}
                    <ArrowUpRight size={13} />
                  </a>
                ))}
              </Panel>
            )}
            {kind === "task" && (
              <Panel title="运行结果">
                <div className="result-grid">
                  {Object.entries(row.result || {})
                    .filter(([, v]) => typeof v !== "object")
                    .map(([k, v]) => (
                      <div key={k}>
                        <span>
                          {(
                            {
                              discovered: "发现",
                              downloaded: "下载",
                              skipped: "跳过",
                              failed: "失败",
                              stop_reason: "停止原因",
                              known_consecutive: "连续已下载",
                              known_threshold: "停止阈值",
                              source: "当前来源",
                              last_id: "最后作品",
                              message: "说明",
                            } as any
                          )[k] || k}
                        </span>
                        <strong>
                          {k === "stop_reason"
                            ? stopNames[String(v)] || String(v)
                            : String(v)}
                        </strong>
                      </div>
                    ))}
                </div>
                {row.result?.sources?.map((source: any, index: number) => (
                  <p key={index}>
                    {source.source} · {stopText(source)}
                  </p>
                ))}
              </Panel>
            )}
            <details className="raw-details">
              <summary>诊断数据</summary>
              <pre>{JSON.stringify(row, null, 2)}</pre>
            </details>
          </>
        )}
      </div>
    </Modal>
  );
}
function AddLinks({ close, act }: { close: () => void; act: Act }) {
  const [platform, setPlatform] = useState("xhs"),
    [text, setText] = useState(""),
    [confirmXCookie, setConfirmXCookie] = useState(false),
    [pending, setPending] = useState(false);
  return (
    <Modal className="dialog" label="添加链接下载" onDismiss={close}>
      <form
        className="dialog-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (platform === "x" && !confirmXCookie) return;
          setPending(true);
          try {
            const result =
              platform === "telegram"
                ? await act("/api/telegram/api/downloads/links", {
                    links: text,
                  })
                : await act("/api/tasks", {
                    platform,
                    kind: "links",
                    payload: { urls: text.match(/https?:\/\/[^\s<>]+/g) || [] },
                  });
            if (result) close();
          } finally {
            setPending(false);
          }
        }}
      >
        <div className="drawer-heading">
          <h2>添加链接下载</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭添加链接"
            onClick={close}
          >
            <Close size={20} />
          </button>
        </div>
        <label className="field">
          <span>平台</span>
          <select
            value={platform}
            onChange={(e) => {
              setPlatform(e.target.value);
              setConfirmXCookie(false);
            }}
          >
            {Object.entries(names).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        {platform === "x" && (
          <>
            <div className="notice warning">
              注意：在控制台提交 X 链接会在 Docker 侧启动 Playwright 无头浏览器并使用本地 x_cookies.txt 访问推文页面。如不想动用服务端 Cookie，建议在 Chrome 打开推文后使用 X 油猴脚本直推。
            </div>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={confirmXCookie}
                onChange={(e) => setConfirmXCookie(e.target.checked)}
              />
              <span>我确认本次使用服务端 Cookie 与无头浏览器抓取 X 链接</span>
            </label>
          </>
        )}
        <label className="field">
          <span>作品或消息链接</span>
          <textarea
            data-initial-focus
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="每行一个链接，也可粘贴包含链接的分享文本"
            required
          />
        </label>
        <p className="panel-description">
          重复的运行任务会合并；已下载内容以持久记录判断。
        </p>
        <button
          className="primary"
          disabled={
            pending ||
            !text.match(/https?:\/\//) ||
            (platform === "x" && !confirmXCookie)
          }
        >
          <Plus size={16} />
          {pending ? "正在提交…" : "加入下载队列"}
        </button>
      </form>
    </Modal>
  );
}
class ErrorBoundary extends Component<
  { resetKey?: string; children: ReactNode },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(err: Error) {
    return { error: err?.message || "页面渲染出错" };
  }
  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: "" });
    }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary">
          <TriangleAlert size={28} />
          <strong>页面加载出现异常</strong>
          <p>{this.state.error}</p>
          <div className="row-actions">
            <button
              className="primary"
              onClick={() => this.setState({ error: "" })}
            >
              重试渲染
            </button>
            <button
              onClick={() => {
                this.setState({ error: "" });
                location.hash = "home";
              }}
            >
              返回概览
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
function App() {
  const [route, setRoute] = useState(location.hash.slice(1) || "home"),
    [menu, setMenu] = useState(false),
    [auth, setAuth] = useState<any>(null),
    [password, setPassword] = useState(""),
    [notice, setNotice] = useState<{ text: string; error: boolean } | null>(
      null,
    ),
    [selection, setSelection] = useState<{ kind: string; row: any } | null>(
      null,
    ),
    [add, setAdd] = useState(false),
    [busy, setBusy] = useState(0);
  const [active, parameter] = route.split(":");
  const overviewBadge = useData(
    auth?.authenticated ? "/api/overview" : null,
    15000,
  );
  const pushErrorCount =
    Number(overviewBadge.value?.browser_push?.x?.today_error_count || 0) +
    Number(overviewBadge.value?.browser_push?.xhs?.today_error_count || 0);
  const taskAlertCount = Number(overviewBadge.value?.counts?.errors || 0);
  function go(next: string) {
    location.hash = next;
    setMenu(false);
    setSelection(null);
  }
  useEffect(() => {
    const change = () => setRoute(location.hash.slice(1) || "home");
    window.addEventListener("hashchange", change);
    const check = () =>
      api("/api/auth/status")
        .then(setAuth)
        .catch((e) => setNotice({ text: e.message, error: true }));
    check();
    window.addEventListener("nas-unauthorized", check);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("nas-unauthorized", check);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);
  const act: Act = async (path, body = {}, method = "POST") => {
    setBusy((n) => n + 1);
    try {
      const data = await api(path, body, method);
      setNotice({
        text: data.id
          ? data.created === false
            ? "相同任务已在队列中"
            : "任务已加入队列"
          : "操作已完成",
        error: false,
      });
      refresh();
      return data;
    } catch (e: any) {
      setNotice({ text: e.message, error: true });
      return null;
    } finally {
      setBusy((n) => n - 1);
    }
  };
  const open: Open = (kind, row) => setSelection({ kind, row });
  if (!auth)
    return (
      <div className="boot-screen">
        <Logo />
        <h1>NAS自动下载</h1>
        <p>{notice?.text || "正在连接控制台…"}</p>
      </div>
    );
  if (auth.bootstrap_required)
    return (
      <div className="login-screen">
        <div className="dialog">
          <Logo />
          <h1>初始化 NAS自动下载</h1>
          <p>请在部署环境中设置 NAS_CONSOLE_INITIAL_PASSWORD 并重新创建控制台容器，然后刷新此页面。</p>
        </div>
      </div>
    );
  if (!auth.authenticated)
    return (
      <div className="login-screen">
        <form
          className="dialog"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api("/api/auth/login", { password });
              setPassword("");
              setAuth(await api("/api/auth/status"));
            } catch (e: any) {
              setNotice({ text: e.message, error: true });
            }
          }}
        >
          <Logo />
          <h1>登录 NAS自动下载</h1>
          <p>使用控制台密码登录。</p>
          <input
            aria-label="登录密码"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button className="primary">登录</button>
          {notice && <p className="inline-error">{notice.text}</p>}
        </form>
      </div>
    );
  return (
    <div className="app-shell">
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <a className="brand" href="#home">
          <Logo />
          <span>
            NAS自动下载<small>媒体下载与归档</small>
          </span>
        </a>
        <nav>
          {nav.map(([key, label, Icon]) => {
            const count =
              key === "push"
                ? pushErrorCount
                : key === "errors"
                  ? taskAlertCount
                  : 0;
            return (
              <button
                className={active === key ? "active" : ""}
                key={key}
                onClick={() => go(key)}
              >
                <Icon size={19} />
                <span className="nav-label">{label}</span>
                {count > 0 && <span className="nav-badge">{count}</span>}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <span>
            <i />
            个人 NAS
          </span>
          <small>v4 · 工作区重建版</small>
          {auth.enabled && (
            <button
              className="link-button"
              onClick={async () => {
                await api("/api/auth/logout", {});
                setAuth(await api("/api/auth/status"));
              }}
            >
              <LogOut size={15} />
              退出登录
            </button>
          )}
        </div>
      </aside>
      {menu && <div className="nav-overlay" onClick={() => setMenu(false)} />}
      <div className="main-shell">
        <header className="topbar">
          <div>
            <button
              className="icon-button mobile-menu"
              aria-label="打开导航"
              onClick={() => setMenu(!menu)}
            >
              <Menu size={21} />
            </button>
            <span>{nav.find((n) => n[0] === active)?.[1] || "总览"}</span>
            <span className="topbar-divider">/</span>
            <small>NAS自动下载</small>
          </div>
          <div>
            <span className="refresh-status">
              {busy ? "正在执行…" : "每 5 秒更新"}
            </span>
            <button
              className="icon-button"
              aria-label="刷新数据"
              onClick={refresh}
            >
              <RefreshCw size={17} className={busy ? "spinning" : ""} />
            </button>
            <button className="top-add" onClick={() => setAdd(true)}>
              <Plus size={17} />
              <span>添加链接</span>
            </button>
          </div>
        </header>
        <main>
          <ErrorBoundary resetKey={route}>
            {active === "home" ? (
              <Home {...{ act, go, open }} />
            ) : active === "push" ? (
              <BrowserPushCenter
                key={route}
                initial={parameter}
                act={act}
                open={open}
              />
            ) : active === "downloads" ? (
              <Downloads
                key={route}
                {...{ act, open }}
                initial={parameter}
                add={() => setAdd(true)}
              />
            ) : active === "workspace" ? (
              <Collection key="assets" kind="assets" {...{ act, open }} />
            ) : active === "records" ? (
              <Collection key="records" kind="records" {...{ act, open }} />
            ) : active === "errors" ? (
              <Errors act={act} />
            ) : active === "settings" ? (
              <Settings key={route} initial={parameter} act={act} go={go} />
            ) : active === "logs" ? (
              <Logs />
            ) : (
              <Home {...{ act, go, open }} />
            )}
          </ErrorBoundary>
        </main>
        <footer className="app-footer">
          NAS自动下载 <span>新内容增量同步 · 硬件处理 · 自动归档</span>
        </footer>
      </div>
      {notice && (
        <div
          className={`toast ${notice.error ? "error" : ""}`}
          role={notice.error ? "alert" : "status"}
        >
          {notice.error ? <TriangleAlert size={18} /> : <Check size={18} />}
          <span>{notice.text}</span>
          <button
            aria-label="关闭提示"
            className="icon-button"
            onClick={() => setNotice(null)}
          >
            <Close size={16} />
          </button>
        </div>
      )}
      <Drawer {...{ selection, act }} close={() => setSelection(null)} />
      {add && <AddLinks close={() => setAdd(false)} act={act} />}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
