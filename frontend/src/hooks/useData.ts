import { useEffect, useState } from "react";
import { api } from "../api";

export function useData(path: string | null, interval = 5000) {
  const [value, setValue] = useState<any>(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (!path) {
      setValue(null);
      return;
    }
    let alive = true;
    const load = () =>
      api(path)
        .then((v) => {
          if (alive) {
            setValue(v);
            setError("");
          }
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    setValue(null);
    load();
    const timer = window.setInterval(load, interval);
    window.addEventListener("nas-refresh", load);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("nas-refresh", load);
    };
  }, [path, interval]);
  return { value, error };
}
