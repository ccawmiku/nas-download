import { useEffect, useState } from "react";
import { Download, Search, ArrowRight } from "lucide-react";
import { names, stamp } from "../format";

import { useData } from "../hooks/useData";
import { Empty, Panel, DataStatus, Pager } from "../ui/primitives";

export function Logs() {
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
          <h1>系统日志</h1>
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
              aria-label="搜索日志内容"
              placeholder="搜索日志内容"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>
        {error && data && <p className="inline-error" role="alert">{error}</p>}
        <div className="log-view">
          {!data ? <DataStatus loading="正在读取日志…" error={error} /> : data.items.length ? (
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
