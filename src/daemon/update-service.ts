export interface UpdateInfo {
  currentVersion: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  url?: string;
  publishedAt?: string;
  assets?: Array<{ name: string; size: number; url: string }>;
  error?: string;
}

function normalizeVersion(v: string): number[] {
  return String(v)
    .replace(/^v/i, "")
    .split(/[.\-+]/)
    .slice(0, 3)
    .map((p) => Number.parseInt(p, 10) || 0);
}

export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a);
  const pb = normalizeVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export async function checkForUpdate(currentVersion: string): Promise<UpdateInfo> {
  const repo = process.env.HELM_REPO || "andrewherubin/opencode-agent-platform";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "helm-update-check" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { currentVersion, error: `github_http_${res.status}` };
    const data = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      published_at?: string;
      assets?: Array<{ name: string; size: number; browser_download_url: string }>;
    };
    const latestVersion = (data.tag_name || "").replace(/^v/i, "") || undefined;
    const assets = (data.assets ?? [])
      .filter((a) => /\.exe$/i.test(a.name) && !/blockmap/i.test(a.name))
      .map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url }));
    return {
      currentVersion,
      latestVersion,
      updateAvailable: latestVersion ? compareVersions(latestVersion, currentVersion) > 0 : false,
      url: data.html_url,
      publishedAt: data.published_at,
      assets,
    };
  } catch (error) {
    return { currentVersion, error: error instanceof Error ? error.message : String(error) };
  }
}
