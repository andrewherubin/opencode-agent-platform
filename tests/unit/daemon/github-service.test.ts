import { describe, expect, it } from "vitest";
import { getGitHubContext, parseGitHubRemote } from "../../../src/daemon/github-service.js";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("parseGitHubRemote", () => {
  it("parses https URLs with and without .git", () => {
    expect(parseGitHubRemote("https://github.com/acme/widgets")).toEqual({ owner: "acme", repo: "widgets" });
    expect(parseGitHubRemote("https://github.com/acme/widgets.git")).toEqual({ owner: "acme", repo: "widgets" });
    expect(parseGitHubRemote("https://github.com/acme/widgets/")).toEqual({ owner: "acme", repo: "widgets" });
  });

  it("parses git@ and ssh URLs", () => {
    expect(parseGitHubRemote("git@github.com:acme/widgets.git")).toEqual({ owner: "acme", repo: "widgets" });
    expect(parseGitHubRemote("ssh://git@github.com/acme/widgets.git")).toEqual({ owner: "acme", repo: "widgets" });
  });

  it("handles non-GitHub and empty remotes", () => {
    expect(parseGitHubRemote(undefined)).toBeUndefined();
    expect(parseGitHubRemote("")).toBeUndefined();
    expect(parseGitHubRemote("https://gitlab.com/acme/widgets.git")).toBeUndefined();
    expect(parseGitHubRemote("https://bitbucket.org/acme/widgets")).toBeUndefined();
  });
});

describe("getGitHubContext", () => {
  it("returns null source when the remote is not GitHub", async () => {
    const ctx = await getGitHubContext("ignored", { remoteUrl: "https://gitlab.com/acme/widgets" });
    expect(ctx.source).toBeNull();
  });

  it("maps the REST fallback into structured PRs, runs, and pages", async () => {
    const fetcher = (async (input: any) => {
      const url = String(input);
      if (url.includes("/pulls")) {
        return jsonResponse([
          { number: 12, title: "Add widgets", head: { ref: "feat/widgets" }, user: { login: "alice" }, html_url: "https://github.com/acme/widgets/pull/12", state: "open", draft: false },
        ]);
      }
      if (url.includes("/actions/runs")) {
        return jsonResponse({ workflow_runs: [{ name: "CI", conclusion: "success", status: "completed", head_branch: "main", html_url: "https://github.com/acme/widgets/actions/runs/7" }] });
      }
      if (url.includes("/pages")) {
        return jsonResponse({ html_url: "https://acme.github.io/widgets/", status: "built" });
      }
      throw new Error("unexpected url " + url);
    }) as unknown as typeof fetch;

    const ctx = await getGitHubContext("ignored", {
      remoteUrl: "https://github.com/acme/widgets",
      fetcher,
      runShell: async () => { throw new Error("gh missing"); },
    });

    expect(ctx.source).toBe("rest");
    expect(ctx.owner).toBe("acme");
    expect(ctx.repo).toBe("widgets");
    expect(ctx.prs?.[0]).toMatchObject({ number: 12, headRefName: "feat/widgets", author: "alice", state: "open" });
    expect(ctx.pages?.url).toBe("https://acme.github.io/widgets/");
  });

  it("uses the gh CLI when available", async () => {
    const runShell = async (args: string[]) => {
      const cmd = args.join(" ");
      if (cmd.includes("pr list")) return JSON.stringify([{ number: 3, title: "Fix", headRefName: "fix/thing", author: { login: "bob" }, url: "https://github.com/acme/widgets/pull/3", state: "open", isDraft: false }]);
      if (cmd.includes("run list")) return JSON.stringify([{ name: "CI", conclusion: "failure", status: "completed", headBranch: "main", url: "https://github.com/acme/widgets/actions/runs/9" }]);
      if (cmd.includes("api")) return JSON.stringify({ url: "https://acme.github.io/widgets/", active: true });
      throw new Error("unexpected: " + cmd);
    };

    const ctx = await getGitHubContext("ignored", { remoteUrl: "git@github.com:acme/widgets.git", runShell });

    expect(ctx.source).toBe("gh-cli");
    expect(ctx.prs?.[0]).toMatchObject({ number: 3, author: "bob" });
    expect(ctx.runs?.[0]).toMatchObject({ name: "CI", conclusion: "failure" });
    expect(ctx.pages?.active).toBe(true);
  });
});
