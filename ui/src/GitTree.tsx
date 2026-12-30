import type { WorktreeEntry } from "./App";

interface GitTreeProps {
  git?: { branch?: string; dirty?: boolean };
  worktrees?: WorktreeEntry[];
}

function basenameOf(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function GitTree({ git, worktrees }: GitTreeProps) {
  const mainEntry = worktrees?.find(w => w.isMain) ?? worktrees?.[0];
  const taskEntries = (worktrees || []).filter(w => !w.isMain);
  const mainLabel = mainEntry?.branch || git?.branch || "main";
  const clean = git?.dirty !== true;
  return (
    <div className="gitTree">
      <div className="gitTreeTrunk" aria-hidden="true" />
      <div className="gitTreeRow" title={mainEntry?.path}>
        <span className="gitNode" aria-hidden="true" />
        <span className="gitLabel">{mainLabel}</span>
        <span className="pill">main</span>
        <span className={`pill ${clean ? "clean" : "dirty"}`}>{clean ? "clean" : "dirty"}</span>
        {mainEntry && <span className="wtPath">{mainEntry.path}{mainEntry.taskId ? ` (task ${mainEntry.taskId})` : ""}</span>}
      </div>
      {taskEntries.map(w => {
        const label = w.branch || basenameOf(w.path);
        const isActive = w.active === true;
        return (
          <div key={w.path} className="gitTreeRow" title={w.path}>
            <span className="gitNode" aria-hidden="true" />
            <span className="gitLabel">{label}</span>
            {isActive ? <span className="pill active">active</span> : <span className="pill old">old</span>}
            {w.prunable ? <span className="pill prunable">prunable</span> : null}
            <span className="wtPath">{w.path}{w.taskId ? ` (task ${w.taskId})` : ""}</span>
          </div>
        );
      })}
    </div>
  );
}
