import { Cpu, Download, House, Images, Layers3, LogOut, ScrollText, Send, Settings2, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { Logo } from "./primitives";

const groups = [
  { title: "总览", links: [["home", "运行总览", House]] },
  { title: "采集与归档", links: [["push", "浏览器采集", Send], ["downloads", "下载任务", Download], ["workspace", "处理工作区", Layers3], ["records", "媒体归档", Images]] },
  { title: "运维", links: [["errors", "失败恢复", TriangleAlert], ["logs", "系统日志", ScrollText], ["updates", "依赖版本", Cpu]] },
  { title: "配置", links: [["settings", "平台配置", SlidersHorizontal], ["settings:general", "系统设置", Settings2]] },
] as const;

export function navigationItem(route: string) {
  const key = route.split(":")[0] === "settings" && route.split(":")[1] === "general"
    ? "settings:general" : route.split(":")[0];
  for (const group of groups) {
    const item = group.links.find(([id]) => id === key);
    if (item) return { key, title: item[1], group: group.title };
  }
  return { key: "home", title: "运行总览", group: "总览" };
}

export function Navigation({ route, counts, go, logout }: {
  route: string;
  counts: Record<string, number>;
  go: (route: string) => void;
  logout?: () => void;
}) {
  const { key: active } = navigationItem(route);
  return (
    <>
      <a className="brand" href="#home" onClick={(event) => { event.preventDefault(); go("home"); }}>
        <Logo />
        <span>NAS Download<small>媒体采集与归档</small></span>
      </a>
      <nav className="product-nav" aria-label="控制台主导航">
        {groups.map(({ title, links }) => (
          <section key={title} aria-label={title}>
            {title !== "总览" && <p className="nav-group-label">{title}</p>}
            {links.map(([key, label, Icon]) => (
              <a href={`#${key}`} key={key} aria-current={key === active ? "page" : undefined}
                title={label} onClick={(event) => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  go(key);
                }}>
                <Icon size={17} aria-hidden="true" />
                <span className="nav-label">{label}</span>
                {counts[key] > 0 && <span className="nav-badge">{counts[key]}</span>}
              </a>
            ))}
          </section>
        ))}
      </nav>
      {logout && (
        <div className="sidebar-bottom">
          <button className="link-button" type="button" onClick={logout} aria-label="退出登录" title="退出登录">
            <LogOut size={16} /><span>退出登录</span>
          </button>
        </div>
      )}
    </>
  );
}
