import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { names, stamp } from "../format";
import { type Act } from "../api";
import { useData } from "../hooks/useData";
import { Mark, Empty, Panel, DataStatus, Pager } from "../ui/primitives";

export function Errors({ act, go }: { act: Act; go: (route: string) => void }) {
  const [page, setPage] = useState(1), [q, setQ] = useState(""), [platform, setPlatform] = useState("");
  const { value: data, error } = useData(`/api/errors?page=${page}&platform=${platform}&q=${encodeURIComponent(q)}`);
  useEffect(() => setPage(1), [q, platform]);
  useEffect(() => {
    if (data && page > 1 && !data.items.length) setPage(page - 1);
  }, [data, page]);
  return <>
    <div className="page-title"><div><h1>失败恢复</h1>
      <p>集中查看五个平台的下载错误。X 仅收录重试 3 轮后仍失败的内容；其他平台保留原有重试策略。</p>
    </div></div>
    <nav className="related-nav" aria-label="按异常来源排查">
      <span>其他异常</span>
      <button onClick={() => go("push")}>推送与授权</button>
      <button onClick={() => go("downloads")}>下载任务</button>
      <button onClick={() => go("downloads:telegram")}>Telegram 连接</button>
      <button onClick={() => go("workspace")}>工作区处理</button>
      <button onClick={() => go("logs")}>系统日志</button>
    </nav>
    <Panel title={`${names[platform] || "全部平台"}下载错误${data ? ` · ${data.total}` : ""}`}>
      <div className="filters">
        <div className="chips">
          {[["", "全部平台"], ...Object.entries(names)].map(([key, name]) => (
            <button className={platform === key ? "selected" : ""} aria-pressed={platform === key} key={key} onClick={() => setPlatform(key)}>{name}</button>
          ))}
        </div>
        <input aria-label="搜索错误链接" placeholder="搜索链接、名称或失败原因" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      {!data && <DataStatus loading="正在读取下载错误…" error={error} />}
      {error && data && <p className="inline-error" role="alert">{error}</p>}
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
