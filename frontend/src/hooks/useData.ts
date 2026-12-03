import { useEffect, useState } from "react";
import { api } from "../api";

type Snapshot = { path: string; value: any; error: string };
const empty = { value: null, error: "" };

export function useData(path: string | null, interval = 5000) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);

  useEffect(() => {
    if (!path) return;
    const scope = new AbortController();
    let request = 0;

    async function load() {
      if (!path) return;
      const version = ++request;
      try {
        const value = await api(path, undefined, "GET", scope.signal);
        if (!scope.signal.aborted && version === request) setSnapshot({ path, value, error: "" });
      } catch (error) {
        if (scope.signal.aborted || version !== request) return;
        setSnapshot(previous => ({
          path,
          value: previous?.path === path ? previous.value : null,
          error: (error as Error).message,
        }));
      }
    }

    void load();
    const timer = window.setInterval(load, interval);
    window.addEventListener("nas-refresh", load);
    return () => {
      scope.abort();
      window.clearInterval(timer);
      window.removeEventListener("nas-refresh", load);
    };
  }, [path, interval]);

  return snapshot?.path === path ? snapshot : empty;
}
