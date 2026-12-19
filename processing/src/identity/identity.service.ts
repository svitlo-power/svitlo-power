import {
  BadGatewayException,
  HttpException,
  Injectable,
  Inject,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import {
  IdentityClient,
  IdentityClientError,
} from "@svitlo-power/shared-typescript";
import { processingConfig } from "../config/processing.config.js";

@Injectable()
export class IdentityService {
  private readonly client: IdentityClient;

  constructor(
    @Inject(processingConfig.KEY)
    config: ConfigType<typeof processingConfig>,
  ) {
    this.client = new IdentityClient({
      baseUrl: config.identityApiUrl,
      internalApiToken: config.internalApiToken,
    });
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.request(() => this.client.get<T>(path));
  }

  post<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request(() => this.client.post<T>(path, body));
  }

  put<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request(() => this.client.put<T>(path, body));
  }

  delete<T = unknown>(path: string): Promise<T> {
    return this.request(() => this.client.delete<T>(path));
  }

  private async request<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof IdentityClientError)) throw error;
      if (error.kind === "not-configured" || error.status === 503) {
        throw new ServiceUnavailableException(
          error.detail ?? "Identity Service is unavailable",
        );
      }
      if (
        error.kind === "http" &&
        [400, 404, 409].includes(error.status ?? 0)
      ) {
        throw new HttpException(error.detail ?? error.message, error.status!);
      }
      throw new BadGatewayException(
        error.status === 502
          ? (error.detail ?? "Identity Service failed")
          : "Identity Service request failed",
      );
    }
  }
}
