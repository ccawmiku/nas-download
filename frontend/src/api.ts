

export function refresh() {
  window.dispatchEvent(new Event("nas-refresh"));
}
export async function api(
  path: string,
  body?: unknown,
  method = "POST",
  signal?: AbortSignal,
): Promise<any> {
  const response = await fetch(path, {
    cache: "no-store",
    signal,
    ...(body === undefined
      ? {}
      : {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401)
    window.dispatchEvent(new Event("nas-unauthorized"));
  if (!response.ok)
    throw new Error(
      typeof data.detail === "string"
        ? data.detail
        : response.status === 401
          ? "请登录"
          : `请求失败（${response.status}）`,
    );
  return data;
}

export type Act = (path: string, body?: unknown, method?: string) => Promise<any>;
export type Open = (kind: string, row: any) => void;
