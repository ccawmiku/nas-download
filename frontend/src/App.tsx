import { useEffect, useRef, useState } from "react";
import { Plus, RefreshCw, X as Close, Menu, Check, TriangleAlert, ChevronRight } from "lucide-react";
import { refresh, api, type Act, type Open } from "./api";
import { useData } from "./hooks/useData";
import { Logo } from "./ui/primitives";
import { BrowserPushCenter } from "./features/push";
import { Home, Updates } from "./features/overview";
import { Downloads } from "./features/downloads";
import { Collection } from "./features/collection";
import { Errors } from "./features/errors";
import { Logs } from "./features/logs";
import { Settings } from "./features/settings";
import { Drawer, AddLinks } from "./features/taskDialogs";
import { ErrorBoundary } from "./ui/ErrorBoundary";

import { Modal } from "./ui/dialogs";
import { Navigation, navigationItem } from "./ui/Navigation";
import { ThemeControl } from "./ui/ThemeControl";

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
  const current = navigationItem(route);
  const main = useRef<HTMLElement>(null);
  const pendingPageFocus = useRef(false);
  const overviewBadge = useData(
    auth?.authenticated ? "/api/overview" : null,
    current.key === "home" ? 5000 : 15000,
  );
  const pushErrorCount =
    Number(overviewBadge.value?.browser_push?.x?.today_error_count || 0) +
    Number(overviewBadge.value?.browser_push?.xhs?.today_error_count || 0);
  const taskAlertCount = Number(overviewBadge.value?.counts?.errors || 0);
  function go(next: string) {
    if (next !== route) {
      pendingPageFocus.current = true;
      location.hash = next;
    }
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
    if (!pendingPageFocus.current) return;
    pendingPageFocus.current = false;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [route]);
  useEffect(() => {
    if (!menu) return;
    const desktop = matchMedia("(min-width: 761px)");
    const closeOnDesktop = () => { if (desktop.matches) setMenu(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [menu]);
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
        <h1>NAS Download</h1>
        <p role={notice?.error ? "alert" : "status"}>{notice?.text || "正在连接控制台…"}</p>
      </div>
    );
  if (auth.bootstrap_required)
    return (
      <div className="login-screen">
        <div className="dialog">
          <Logo />
          <h1>初始化 NAS Download</h1>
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
          <h1>登录 NAS Download</h1>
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
  const navigation = {
    route,
    counts: { push: pushErrorCount, errors: taskAlertCount },
    go,
    logout: auth.enabled ? async () => {
      try {
        await api("/api/auth/logout", {});
        setAuth(await api("/api/auth/status"));
        setMenu(false);
      } catch (error) {
        setNotice({ text: (error as Error).message, error: true });
      }
    } : undefined,
  };

  return (
    <div className="app-shell">
      <a className="skip-link" href="#console-content" onClick={(event) => {
        event.preventDefault();
        main.current?.focus();
      }}>跳到主要内容</a>
      <aside className="sidebar"><Navigation {...navigation} /></aside>
      {menu && (
        <Modal id="mobile-navigation" className="mobile-navigation" label="导航" onDismiss={() => setMenu(false)} dismissOnBackdrop>
          <button className="icon-button nav-close" data-initial-focus aria-label="关闭导航" onClick={() => setMenu(false)}>
            <Close size={20} />
          </button>
          <Navigation {...navigation} />
        </Modal>
      )}
      <div className="main-shell">
        <header className="topbar">
          <div>
            <button
              className="icon-button mobile-menu"
              aria-label="打开导航"
              aria-expanded={menu}
              aria-controls={menu ? "mobile-navigation" : undefined}
              onClick={() => setMenu(true)}
            >
              <Menu size={21} />
            </button>
            <span className="breadcrumb-group">{current.group}</span>
            <ChevronRight size={13} className="breadcrumb-separator" aria-hidden="true" />
            <strong>{current.title}</strong>
          </div>
          <div>
            <span className="refresh-status">
              {busy ? "正在执行…" : "自动刷新"}
            </span>
            <button
              className="icon-button"
              aria-label="刷新数据"
              onClick={refresh}
            >
              <RefreshCw size={17} className={busy ? "spinning" : ""} />
            </button>
            <ThemeControl />
            <button className="top-add" onClick={() => setAdd(true)}>
              <Plus size={17} />
              <span>添加链接</span>
            </button>
          </div>
        </header>
        <main id="console-content" ref={main} tabIndex={-1}>
          <ErrorBoundary resetKey={route}>
            {active === "home" ? (
              <Home {...{ act, go, open }} overview={overviewBadge} />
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
              <Errors act={act} go={go} />
            ) : active === "settings" ? (
              <Settings key={route} initial={parameter} act={act} go={go} />
            ) : active === "updates" ? (
              <Updates act={act} overview={overviewBadge} />
            ) : active === "logs" ? (
              <Logs />
            ) : (
              <Home {...{ act, go, open }} overview={overviewBadge} />
            )}
          </ErrorBoundary>
        </main>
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
      {selection && <Drawer {...{ selection, act }} error={notice?.error ? notice.text : undefined} close={() => setSelection(null)} />}
      {add && <AddLinks close={() => setAdd(false)} act={act} error={notice?.error ? notice.text : undefined} />}
    </div>
  );
}
