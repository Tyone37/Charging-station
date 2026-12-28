export async function withBusyButton(el, action, onError) {
  if (el.disabled) return;
  const children = [...el.childNodes];
  el.disabled = true;
  el.setAttribute("aria-busy", "true");
  el.textContent = "Đang xử lý…";
  try {
    await action();
  } catch (error) {
    onError(error);
  } finally {
    if (el.isConnected) {
      el.disabled = false;
      el.replaceChildren(...children);
    }
    el.removeAttribute("aria-busy");
  }
}

export function createApiClient({
  getUser,
  onSessionExpired,
  storage,
  fetchImpl = fetch,
  randomUUID = () => crypto.randomUUID(),
}) {
  const read = (key) => {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  };
  const write = (key, value) => {
    try {
      value === null ? storage.removeItem(key) : storage.setItem(key, value);
    } catch {}
  };
  const pending = new Map();
  return async (path, options = {}) => {
    const method = options.method || "GET";
    const headers = { Accept: "application/json" };
    const user = getUser();
    const request = {
      method,
      headers,
      credentials: "same-origin",
      signal: AbortSignal.timeout(12000),
    };
    let storageKey;
    let persistIntent = true;
    if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      if (user?.csrfToken) headers["X-CSRF-Token"] = user.csrfToken;
      request.body = JSON.stringify(options.body || {});
      if (!path.startsWith("/auth/")) {
        // Credential-bearing account creation must never put a password in
        // sessionStorage keys. An ambiguous request can retry within this page;
        // after reload UNIQUE identifier still prevents a second account.
        persistIntent =
          options.body?.password === undefined &&
          !path.endsWith("/rating") &&
          !path.startsWith("/wallet/security") &&
          !path.includes("/upload-image");
        if (path.startsWith("/wallet/")) {
          const {pin,newPin,password,...intent} = options.body || {};
          storageKey = "wallet:"+user?.accountId+":"+path+":"+JSON.stringify(intent);
        }
        storageKey ??= `ev-action:${user?.accountId}:${method}:${path}:${request.body}`;
        headers["Idempotency-Key"] =
          (persistIntent ? read(storageKey) : null) ||
          pending.get(storageKey) ||
          randomUUID();
        pending.set(storageKey, headers["Idempotency-Key"]);
        if (persistIntent) write(storageKey, headers["Idempotency-Key"]);
      }
    }
    let response;
    try {
      response = await fetchImpl(`/api/v1${path}`, request);
    } catch {
      const error = new Error(
        "Mất kết nối. Bạn có thể thử lại; mã yêu cầu được giữ để tránh thao tác trùng.",
      );
      error.code = "NETWORK_ERROR";
      throw error;
    }
    let body;
    try {
      body = response.status === 204 ? {} : await response.json();
    } catch {
      const error = new Error(
        "Phản hồi chưa đầy đủ. Hãy thử lại để tra cứu cùng yêu cầu.",
      );
      error.code = "NETWORK_ERROR";
      throw error;
    }
    if (storageKey && response.status < 500) {
      if (persistIntent) write(storageKey, null);
      pending.delete(storageKey);
    }
    if (!response.ok) {
      const error = Object.assign(
        new Error(body.message || "Không thể hoàn tất yêu cầu."),
        body,
        { status: response.status },
      );
      if (
        response.status === 401 &&
        path !== "/auth/login" &&
        path !== "/auth/register" &&
        path !== "/auth/me" &&
        getUser?.()
      ) {
        onSessionExpired();
      }
      throw error;
    }
    return body;
  };
}
