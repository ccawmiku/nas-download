import { useEffect, useState } from "react";
import { House, Download, Layers3, Images, SlidersHorizontal, ScrollText, Plus, RefreshCw, X as Close, Menu, Check, TriangleAlert, LogOut, Send } from "lucide-react";
import { refresh, api, type Act, type Open } from "./api";
import { useData } from "./hooks/useData";
import { Logo } from "./ui/primitives";
import { BrowserPushCenter } from "./features/push";
import { Home } from "./features/overview";
import { Downloads } from "./features/downloads";
import { Collection } from "./features/collection";
import { Errors } from "./features/errors";
import { Logs } from "./features/logs";
import { Settings } from "./features/settings";
import { Drawer, AddLinks } from "./features/taskDialogs";
import { ErrorBoundary } from "./ui/ErrorBoundary";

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

export function App() {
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
