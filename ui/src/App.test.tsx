import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { App } from "./App";

function ok(body: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  });
}

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/health")) return ok({ status: "ok", version: "x" });
      if (url.startsWith("/api/projects")) return ok({ items: [] });
      if (url.startsWith("/api/tasks")) return ok({ items: [] });
      if (url.startsWith("/api/alerts")) return ok({ items: [] });
      if (url.startsWith("/api/usage/summary")) return ok({ summary: {} });
      if (url.startsWith("/api/metrics/overview")) return ok(null);
      if (url.startsWith("/api/metrics/timeseries")) return ok({ days: [] });
      return ok({});
    }),
  );
}

describe("App", () => {
  it("renders the sidebar brand and the Run page", async () => {
    stubFetch();
    render(<App />);

    expect(await screen.findByText("Quarterdeck")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Run" })).toBeInTheDocument();
    // The health fetch resolves and flips the sidebar status to connected.
    expect(await screen.findByText("Daemon connected")).toBeInTheDocument();
  });

  it("switches pages when a nav item is clicked", async () => {
    stubFetch();
    render(<App />);
    await screen.findByText("Daemon connected");

    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(screen.getByRole("heading", { name: "Projects" })).toBeInTheDocument();
  });
});
