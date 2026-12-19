export type IdentityClientErrorKind =
  "not-configured" | "timeout" | "network" | "http" | "invalid-response";

export class IdentityClientError extends Error {
  constructor(
    message: string,
    readonly kind: IdentityClientErrorKind,
    readonly status?: number,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "IdentityClientError";
  }
}

export interface IdentityClientOptions {
  baseUrl: string;
  internalApiToken: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Minimal service-to-service client for Identity's private `/internal/v1` API. */
export class IdentityClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: IdentityClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  post<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  put<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>("PUT", path, body);
  }

  delete<T = unknown>(path: string): Promise<T> {
    return this.request<T>("DELETE", path);
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const baseUrl = this.options.baseUrl.trim();
    const token = this.options.internalApiToken.trim();
    if (!baseUrl || !token) {
      throw new IdentityClientError(
        "Identity API URL or internal token is not configured",
        "not-configured",
      );
    }

    let response: Response;
    try {
      response = await this.fetchImpl(
        new URL(path.replace(/^\/+/, ""), `${baseUrl.replace(/\/+$/, "")}/`),
        {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
        },
      );
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new IdentityClientError(
        `Identity ${method} ${path} ${timedOut ? "timed out" : "failed"}`,
        timedOut ? "timeout" : "network",
      );
    }

    const responseText = await response.text();
    let responseBody: unknown = null;
    if (responseText) {
      try {
        responseBody = JSON.parse(responseText);
      } catch {
        if (response.ok) {
          throw new IdentityClientError(
            `Identity ${method} ${path} returned invalid JSON`,
            "invalid-response",
          );
        }
      }
    }

    if (!response.ok) {
      const detail = extractErrorDetail(responseBody, responseText);
      throw new IdentityClientError(
        `Identity ${method} ${path} returned ${response.status}: ${detail}`,
        "http",
        response.status,
        detail,
      );
    }
    return responseBody as T;
  }
}

function extractErrorDetail(body: unknown, fallback: string): string {
  if (
    typeof body === "object" &&
    body !== null &&
    "message" in body &&
    typeof body.message === "string"
  ) {
    return body.message.slice(0, 200);
  }
  return fallback.slice(0, 200);
}
