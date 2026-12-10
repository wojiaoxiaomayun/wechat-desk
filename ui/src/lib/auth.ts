export interface AuthResult {
  code: number;
  msg: string;
  data: null;
}

export const Auth = {
  /**
   * Submit a session request using the browser's same-origin cookie policy.
   * @param path The login or logout endpoint.
   * @param body The credentials for login or an empty object for logout.
   * @returns The result or a user-facing error when the endpoint is unavailable.
   */
  async post(path: "/auth/login" | "/auth/logout", body: Record<string, string>): Promise<AuthResult> {
    try {
      const response = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (response.headers.get("Content-Type")?.includes("application/json")) {
        const result = await response.json() as Partial<AuthResult>;
        if (typeof result?.code === "number" && typeof result.msg === "string") {
          return { code: response.ok ? result.code : response.status, msg: result.msg, data: null };
        }
      }
      return {
        code: response.ok ? 502 : response.status,
        msg: response.status === 429 ? "尝试次数过多，请稍后再试。" : "请求失败，请稍后再试。",
        data: null,
      };
    } catch {
      return { code: 503, msg: "无法连接 WeChatDesk，请检查连接后重试。", data: null };
    }
  },
};
