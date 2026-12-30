import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { LogsPage } from "./LogsPage";

function ok(body: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  });
}

describe("LogsPage", () => {
  it("renders its headings and the empty diagnostics state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/logs")) {
          return ok({ items: [], dir: "/logs", level: "info", retentionDays: 30 });
        }
        if (url.startsWith("/api/diagnostics")) return ok({ items: [] });
        return ok({});
      }),
    );

    render(<LogsPage onOpenTask={() => {}} />);

    expect(screen.getByRole("heading", { name: "Durable logs" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Fix with agent" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create bugfix task" })).toBeInTheDocument();
    expect(await screen.findByText("No bugfix diagnostics yet.")).toBeInTheDocument();
  });
});
