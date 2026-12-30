import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { GitTree } from "./GitTree";

describe("GitTree", () => {
  it("renders the main entry, task entries, and their pills", () => {
    render(
      <GitTree
        git={{ branch: "trunk", dirty: false }}
        worktrees={[
          { path: "C:/repos/quarterdeck", branch: "trunk", isMain: true },
          {
            path: "C:/repos/quarterdeck/.quarterdeck/worktrees/abc-123",
            branch: "feature/abc-123",
            active: true,
            prunable: true,
            taskId: "abc-123",
          },
          {
            path: "C:/repos/quarterdeck/.quarterdeck/worktrees/def-456",
            branch: "feature/def-456",
            active: false,
            taskId: "def-456",
          },
        ]}
      />,
    );

    // Main branch label and state pills.
    expect(screen.getByText("trunk")).toBeInTheDocument();
    expect(screen.getByText("main")).toBeInTheDocument();
    expect(screen.getByText("clean")).toBeInTheDocument();

    // Active/prunable task entry.
    expect(screen.getByText("feature/abc-123")).toBeInTheDocument();
    expect(screen.getByText("active")).toBeInTheDocument();
    expect(screen.getByText("prunable")).toBeInTheDocument();
    expect(screen.getByText(/\(task abc-123\)/)).toBeInTheDocument();

    // Inactive task entry shows "old" and no prunable pill.
    expect(screen.getByText("feature/def-456")).toBeInTheDocument();
    expect(screen.getByText("old")).toBeInTheDocument();
    expect(screen.getByText(/\(task def-456\)/)).toBeInTheDocument();
  });

  it("shows a dirty pill when git.dirty is true", () => {
    render(<GitTree git={{ branch: "trunk", dirty: true }} />);
    expect(screen.getByText("dirty")).toBeInTheDocument();
    expect(screen.queryByText("clean")).not.toBeInTheDocument();
  });
});
