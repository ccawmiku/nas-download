import { useState } from "react";
import { ArrowUpRight, ArrowRight, RefreshCw, Copy, KeyRound, Eye, EyeOff } from "lucide-react";
import { names, pushStatusNames, pushSourceNames, stamp } from "../format";
import { refresh, api, type Act, type Open } from "../api";
import { useData } from "../hooks/useData";
import { Badge, Mark, Empty, Panel, PushBadge, Pager } from "../ui/primitives";

export function PushPlatformCard({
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
export function BrowserPush() {
  return <PushTokenCard compact />;
}
export function BrowserPushCenter({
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
