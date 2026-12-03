import { useState } from "react";
import { Plus, ArrowUpRight, X as Close, FolderOpen } from "lucide-react";
import { names, stopNames, stopText, kinds, stamp, bytes } from "../format";
import { type Act } from "../api";
import { useData } from "../hooks/useData";
import { Badge, Panel } from "../ui/primitives";
import { Modal } from "../ui/dialogs";

import { taskOutcome } from "../taskOutcome";

export function Drawer({
  selection,
  close,
  act,
  error,
}: {
  selection: { kind: string; row: any } | null;
  close: () => void;
  act: Act;
  error?: string;
}) {
  const live = useData(
    selection && ["asset", "task"].includes(selection.kind)
      ? `/api/detail/${selection.kind === "asset" ? "assets" : "tasks"}/${selection.row.id}`
      : null,
  );
  const [fileIndex, setFileIndex] = useState(0);
  const [deleteFailed, setDeleteFailed] = useState(false);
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
  const recordFiles: string[] = kind === "record" && Array.isArray(row.files) ? row.files : [];
  const hasFiles = recordFiles.length > 0;
  const mediaUrl =
    kind === "asset"
      ? `/api/assets/${row.id}/file`
      : hasFiles
        ? `/api/records/${row.platform}/${encodeURIComponent(row.source_id)}/file?index=${fileIndex}`
        : kind === "telegram" && row.url
          ? row.url.replace(/^\/telegram\//, "/api/telegram/")
          : null;
  const path =
    kind === "asset"
      ? row.target
      : kind === "record"
        ? recordFiles[fileIndex] || ""
        : row.file_name || "";
  const video = /\.(mp4|mkv|mov|webm|m4v)$/i.test(path || ""),
    image = /\.(jpg|jpeg|png|webp|gif|bmp|avif)$/i.test(path || "");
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
                setDeleteFailed(false);
                if (await act(`/api/assets/${row.id}/delete`, {})) close();
                else setDeleteFailed(true);
              }}
            >
              确认删除
            </button>
            {deleteFailed && <div className="notice warning" role="alert">{error || "删除失败，请重试。"}</div>}
          </>
        ) : (
          <>
            <Badge state={kind === "task" ? taskOutcome(row).state : row.state || row.status} />
            {recordFiles.length > 1 && (
              <label className="media-file-select">
                预览文件
                <select aria-label="预览文件" value={fileIndex} onChange={event => setFileIndex(Number(event.target.value))}>
                  {recordFiles.map((file, index) => (
                    <option value={index} key={index}>{index + 1}. {file.split(/[\\/]/).pop()}</option>
                  ))}
                </select>
              </label>
            )}
            {mediaUrl && (
              <div className="media-preview">
                {video ? (
                  <video key={mediaUrl} controls preload="metadata" playsInline src={mediaUrl} />
                ) : image ? (
                  <img src={mediaUrl} alt={title} decoding="async" />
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
            {hasFiles && (
              <Panel title={`文件列表 · ${recordFiles.length}`}>
                {recordFiles.map((file, index) => (
                  <a
                    className="file-link"
                    key={index}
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
export function AddLinks({ close, act, error }: { close: () => void; act: Act; error?: string }) {
  const [platform, setPlatform] = useState("xhs"),
    [text, setText] = useState(""),
    [confirmXCookie, setConfirmXCookie] = useState(false),
    [pending, setPending] = useState(false),
    [submitFailed, setSubmitFailed] = useState(false);
  return (
    <Modal className="dialog" label="添加链接下载" onDismiss={close}>
      <form
        className="dialog-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (platform === "x" && !confirmXCookie) return;
          setPending(true);
          setSubmitFailed(false);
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
            else setSubmitFailed(true);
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
            aria-label="平台"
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
        {submitFailed && <div className="notice warning" role="alert">{error || "提交失败，请重试。"}</div>}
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
