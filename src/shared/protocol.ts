// Shared protocol types between daemon, plugin and CLI.

export interface HealthResponse {
  status: "ok";
  version: string;
  pid: number;
  startedAt: number;
  home: string;
}

export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}
