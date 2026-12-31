import { execFileSync } from "node:child_process";

export interface GithubPr {
  number: number;
  title: string;
  headRefName: string;
  author: string;
  url: string;
  state: string;
}

export interface GithubRun {
  name: string;
  conclusion: string | null;
  status: string | null;
  headBranch: string;
  url: string;
}

export interface GithubContext {
  owner?: string;
  repo?: string;
  source: "gh-cli" | "rest" | null;
  prs?: GithubPr[];
  runs?: GithubRun[];
  pages?: { url?: string; active?: boolean };
  error?: string;
}

export interface GithubOptions {
  /** Injectable fetch for tests (REST fallback path). */
  fetcher?: typeof fetch;
  /** Injectable shell runner for tests (gh CLI path). Resolves stdout. */
  runShell?: (args: string[], cwd?: string) => Promise<string>;
  /** Override the origin remote URL (for tests / callers that already resolved it). */
  remoteUrl?: string;
}

function gitRemote(projectPath: string): string | undefined {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: projectPath,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  } catch {
    return undefined;
  }
}

export function parseGitHubRemote(url: string | undefined): { owner: string; repo: string } | undefined {
  if (!url) return undefined;
  const trimmed = url.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  let m = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)$/i);
  if (m) return { owner: m[1], repo: m[2] };
  m = trimmed.match(/^(?:git@|ssh:\/\/git@)github\.com[:/]([^/]+)\/([^/]+)$/i);
  if (m) return { owner: m[1], repo: m[2] };
  return undefined;
}

async function runGh(args: string[], runShell?: GithubOptions["runShell"]): Promise<string> {
  if (runShell) return runShell(args);
  return execFileSync("gh", args, {
    encoding: "utf8",
    timeout: 20000,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function mapGhPrs(raw: string): GithubPr[] {
  const arr = JSON.parse(raw) as Array<{ number: number; title: string; headRefName: string; author?: { login?: string }; url: string; state: string; isDraft?: boolean }>;
  return arr.map((p) => ({
    number: p.number,
    title: p.title,
    headRefName: p.headRefName,
    author: p.author?.login ?? "",
    url: p.url,
    state: p.isDraft ? "draft" : p.state,
  }));
}

function mapGhRuns(raw: string): GithubRun[] {
  const arr = JSON.parse(raw) as Array<{ name: string; conclusion: string | null; status: string | null; headBranch: string; url: string }>;
  return arr.map((r) => ({ name: r.name, conclusion: r.conclusion, status: r.status, headBranch: r.headBranch, url: r.url }));
}

function mapRestPrs(arr: Array<{ number: number; title: string; head?: { ref?: string }; user?: { login?: string }; html_url?: string; state?: string; draft?: boolean }>): GithubPr[] {
  return arr.map((p) => ({
    number: p.number,
    title: p.title,
    headRefName: p.head?.ref ?? "",
    author: p.user?.login ?? "",
    url: p.html_url ?? "",
    state: p.draft ? "draft" : p.state ?? "",
  }));
}

function mapRestRuns(arr: Array<{ name: string; conclusion: string | null; status: string | null; head_branch?: string; html_url?: string }>): GithubRun[] {
  return arr.map((r) => ({ name: r.name, conclusion: r.conclusion, status: r.status, headBranch: r.head_branch ?? "", url: r.html_url ?? "" }));
}

async function viaGhCli(owner: string, repo: string, runShell?: GithubOptions["runShell"]): Promise<GithubContext> {
  const [prsRaw, runsRaw] = await Promise.all([
    runGh(["pr", "list", "--repo", `${owner}/${repo}`, "--json", "number,title,headRefName,author,url,state,isDraft", "--limit", "20"], runShell),
    runGh(["run", "list", "--repo", `${owner}/${repo}`, "--json", "name,conclusion,status,headBranch,url", "--limit", "10"], runShell),
  ]);
  let pages: GithubContext["pages"];
  try {
    const pagesRaw = await runGh(["api", `repos/${owner}/${repo}/pages`, "--jq", "{url: .html_url, active: (.status == \"built\")}"], runShell);
    const cleaned = pagesRaw.trim();
    if (cleaned) {
      const parsed = JSON.parse(cleaned) as { url?: string; active?: boolean };
      if (parsed.url) pages = { url: parsed.url, active: parsed.active };
    }
  } catch {
    // Pages may be disabled or forbidden; not an error.
  }
  return { owner, repo, source: "gh-cli", prs: mapGhPrs(prsRaw), runs: mapGhRuns(runsRaw), pages };
}

async function viaRest(owner: string, repo: string, fetcher: typeof fetch): Promise<GithubContext> {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "quarterdeck" };
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const prs = await (await fetcher(`${base}/pulls?state=open&per_page=20`, { headers })).json();
  const runsBody = (await (await fetcher(`${base}/actions/runs?per_page=10`, { headers })).json()) as { workflow_runs?: unknown };
  const runs = Array.isArray(runsBody) ? runsBody : runsBody.workflow_runs ?? [];
  let pages: GithubContext["pages"];
  try {
    const pr = await fetcher(`${base}/pages`, { headers });
    if (pr.ok) {
      const p = (await pr.json()) as { html_url?: string; status?: string };
      if (p.html_url) pages = { url: p.html_url, active: p.status === "built" };
    }
  } catch {
    // ignore
  }
  return { owner, repo, source: "rest", prs: mapRestPrs(prs as never[]), runs: mapRestRuns(runs as never[]), pages };
}

export async function getGitHubContext(projectPath: string, opts: GithubOptions = {}): Promise<GithubContext> {
  const remoteUrl = opts.remoteUrl !== undefined ? opts.remoteUrl : gitRemote(projectPath);
  const parsed = parseGitHubRemote(remoteUrl);
  if (!parsed) return { source: null };
  const { owner, repo } = parsed;
  try {
    return await viaGhCli(owner, repo, opts.runShell);
  } catch (ghError) {
    try {
      return await viaRest(owner, repo, opts.fetcher ?? fetch);
    } catch (restError) {
      return {
        owner,
        repo,
        source: null,
        error: `gh CLI: ${errorMessage(ghError)}; REST: ${errorMessage(restError)}`,
      };
    }
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message || String(error);
    // gh exits non-zero with a stderr that execFileSync wraps into the message; trim it.
    return message.split(/\r?\n/)[0].slice(0, 200);
  }
  return String(error);
}
