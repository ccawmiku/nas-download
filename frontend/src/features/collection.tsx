import { useEffect, useRef, useState } from "react";
import { Download, LayoutGrid, List, Film, ArrowRight, ShieldCheck, Cpu, FolderOpen } from "lucide-react";
import { names, stamp, bytes } from "../format";
import { type Act, type Open } from "../api";
import { useData } from "../hooks/useData";
import { Badge, Mark, Empty, Panel, Pager, FilterBar, DataStatus } from "../ui/primitives";
import { type ConfirmSpec, ConfirmDialog } from "../ui/dialogs";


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

const supportsLazyMedia = "loading" in HTMLMediaElement.prototype;

function VideoThumbnail({ src }: { src: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element || supportsLazyMedia) return;
    if (!("IntersectionObserver" in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "240px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <video
    ref={video}
    src={supportsLazyMedia || visible ? src : undefined}
    {...(supportsLazyMedia ? { loading: "lazy" } : {})}
    width={320}
    height={180}
    muted
    preload="metadata"
    playsInline
  />;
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
    return <VideoThumbnail key={src} src={src} />;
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

export function Collection({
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
    [mediaType, setMediaType] = useState(""),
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
  const status = useData(kind === "assets" ? "/api/workspace" : null);
  useEffect(() => setPage(1), [platform, state, q]);
  const workspace = kind === "assets";
  const records: any[] = Array.isArray(data?.items) ? data.items : [];
  const items = workspace || !mediaType ? records : records.filter(record => {
    const files: string[] = Array.isArray(record.files) ? record.files : [];
    const hasImage = files.some(file => IMAGE_EXT_RE.test(file));
    const hasVideo = files.some(file => VIDEO_EXT_RE.test(file));
    return mediaType === "image" ? hasImage : mediaType === "video" ? hasVideo : !hasImage && !hasVideo;
  });
  return (
    <>
      <div className="page-title">
        <div>
          <h1>{workspace ? "处理工作区" : "媒体归档"}</h1>
          <p>
            {workspace
              ? "新媒体完成转换和校验后自动入库；此处没有暂停操作。"
              : "按作品查看归档结果、预览媒体和访问原始文件。"}
          </p>
        </div>
        {workspace && (
          <span
            className={`health-pill ${status.value?.available ? "online" : ""}`}
          >
            <i />
            {status.value ? (status.value.available ? "处理服务在线" : "处理服务离线 · 直接入库") : status.error || "正在读取工作区状态…"}
          </span>
        )}
      </div>
      {workspace && status.value && (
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
                aria-pressed={view === "waterfall"}
                onClick={() => toggleView("waterfall")}
              >
                <LayoutGrid size={14} />
                瀑布流
              </button>
              <button
                type="button"
                className={view === "list" ? "selected" : ""}
                aria-pressed={view === "list"}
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
          extra={!workspace && (
            <select aria-label="筛选本页媒体类型" value={mediaType} onChange={event => setMediaType(event.target.value)}>
              <option value="">本页全部类型</option>
              <option value="image">含图片</option>
              <option value="video">含视频</option>
              <option value="other">其他或无文件</option>
            </select>
          )}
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
        {error && data && <p className="inline-error" role="alert">{error}</p>}
        {!data ? <DataStatus loading="正在读取媒体记录…" error={error} /> : items.length ? (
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
                  >
                    <button className="record-open" aria-label={`预览 ${fileTitle}`} onClick={() => open("record", r)} />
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
            title={mediaType ? "本页没有匹配的媒体" : workspace ? "工作区已清空" : "还没有媒体记录"}
            text={
              mediaType ? "可以切换类型，或继续浏览其他页。" : workspace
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
