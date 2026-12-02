import { useEffect, useState } from "react";
import { Download, RotateCcw } from "lucide-react";
import { connectionNames, stamp, bytes } from "../format";
import { type Act, type Open } from "../api";
import { useData } from "../hooks/useData";
import { Badge, Empty, Panel, Switch, Pager } from "../ui/primitives";

export function Telegram({ act, open }: { act: Act; open: Open }) {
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
