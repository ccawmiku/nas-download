import { useEffect, useRef, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

const themes = { system: "跟随系统", light: "浅色", dark: "深色" } as const;
type Theme = keyof typeof themes;

export function savedTheme(): Theme {
  try {
    const saved = localStorage.getItem("nas_console_theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {}
  return "system";
}

export function ThemeControl() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const popover = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const Icon = theme === "dark" ? Moon : theme === "light" ? Sun : Monitor;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    function syncTheme(event: StorageEvent) {
      if (event.key === "nas_console_theme" || event.key === null) setTheme(savedTheme());
    }
    window.addEventListener("storage", syncTheme);
    return () => window.removeEventListener("storage", syncTheme);
  }, []);

  function choose(value: Theme) {
    setTheme(value);
    try {
      if (value === "system") localStorage.removeItem("nas_console_theme");
      else localStorage.setItem("nas_console_theme", value);
    } catch {}
    popover.current?.hidePopover();
    trigger.current?.focus();
  }

  if (!("popover" in HTMLElement.prototype)) {
    return (
      <select className="theme-select" aria-label="外观主题" value={theme} onChange={(event) => choose(event.target.value as Theme)}>
        {Object.entries(themes).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select>
    );
  }

  return (
    <>
      <button ref={trigger} type="button" className="icon-button" popoverTarget="console-theme" aria-label="外观主题" title={themes[theme]}>
        <Icon size={17} />
      </button>
      <div ref={popover} className="theme-popover" id="console-theme" popover="auto" role="group" aria-label="外观主题选项">
        {(Object.keys(themes) as Theme[]).map(key => (
          <button key={key} type="button" aria-pressed={key === theme} onClick={() => choose(key)}>{themes[key]}</button>
        ))}
      </div>
    </>
  );
}
