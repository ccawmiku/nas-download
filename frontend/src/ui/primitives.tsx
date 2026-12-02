import { refresh } from "../api";
import { type ReactNode } from "react";
import { Search, ChevronLeft, ChevronRight, FolderOpen } from "lucide-react";
import { names, initials, stateNames, pushStatusNames } from "../format";
import { type Spec } from "../fields";

export function Badge({ state }: { state: string }) {
  return (
    <span className={`badge ${state}`}>
      <i />
      {stateNames[state] || state}
    </span>
  );
}
export function Mark({ platform }: { platform: string }) {
  return (
    <span className={`platform-mark ${platform}`}>
      {initials[platform] || "N"}
    </span>
  );
}
export function Logo() {
  return <span className="brand-symbol"><img src="/logo.svg" alt="" width={37} height={37} /></span>;
}
export function Empty({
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
export function DataStatus({ loading, error }: { loading: string; error?: string }) {
  return error ? (
    <div className="data-status notice warning" role="alert">
      <span>{error}</span>
      <button type="button" onClick={refresh}>重新加载</button>
    </div>
  ) : <div className="loading" role="status">{loading}</div>;
}

export function Panel({
  id,
  title,
  extra,
  children,
  className = "",
}: {
  id?: string;
  title: string;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`} id={id} tabIndex={id ? -1 : undefined} aria-label={id ? title : undefined}>
      <div className="panel-heading">
        <h2>{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}
export function Switch({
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

export function PushBadge({ status }: { status: string }) {
  return (
    <span className={`badge push-${status}`}>
      <i />
      {pushStatusNames[status] || status}
    </span>
  );
}

export function Pager({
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
    <nav className="pager" aria-label="结果分页">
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
    </nav>
  );
}
export function FilterBar({
  platform,
  setPlatform,
  q,
  setQ,
  state,
  setState,
  states,
  extra,
}: {
  platform: string;
  setPlatform: (s: string) => void;
  q: string;
  setQ: (s: string) => void;
  state: string;
  setState: (s: string) => void;
  states: string[];
  extra?: ReactNode;
}) {
  return (
    <div className="filters">
      <div className="chips">
        <button
          className={!platform ? "selected" : ""}
          aria-pressed={!platform}
          onClick={() => setPlatform("")}
        >
          全部平台
        </button>
        {Object.entries(names).map(([key, name]) => (
          <button
            className={platform === key ? "selected" : ""}
            aria-pressed={platform === key}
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
            aria-label="搜索名称、路径或内容"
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
        {extra}
      </div>
    </div>
  );
}

export function Field({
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
