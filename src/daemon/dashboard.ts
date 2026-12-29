export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>opencode-agent-platform</title>
<style>
  :root { color-scheme: dark; }
  body { font-family: system-ui, sans-serif; margin: 0; background: #0b1020; color: #e6e9f2; }
  header { padding: 16px 24px; background: #121a33; border-bottom: 1px solid #243055; }
  h1 { margin: 0; font-size: 18px; }
  main { padding: 24px; display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); }
  .card { background: #121a33; border: 1px solid #243055; border-radius: 10px; padding: 16px; }
  .card h2 { margin: 0 0 8px; font-size: 14px; color: #9fb0d9; text-transform: uppercase; letter-spacing: .06em; }
  pre { white-space: pre-wrap; word-break: break-word; font-size: 12px; max-height: 240px; overflow: auto; }
  .status { font-size: 13px; }
  button { background: #2a3a66; color: #e6e9f2; border: 1px solid #3a4f86; border-radius: 6px; padding: 6px 10px; cursor: pointer; }
</style>
</head>
<body>
<header><h1>opencode-agent-platform dashboard</h1></header>
<main>
  <div class="card"><h2>Health</h2><div id="health" class="status">loading...</div></div>
  <div class="card"><h2>Usage summary</h2><pre id="usage">loading...</pre></div>
  <div class="card"><h2>Alerts</h2><pre id="alerts">loading...</pre><button onclick="refresh()">Refresh</button></div>
  <div class="card"><h2>Tasks</h2><pre id="tasks">loading...</pre></div>
</main>
<script>
async function get(path){ const r = await fetch(path); return r.json(); }
async function refresh(){
  try { document.getElementById('health').textContent = JSON.stringify(await get('/api/health')); } catch(e){ document.getElementById('health').textContent = String(e); }
  try { document.getElementById('usage').textContent = JSON.stringify(await get('/api/usage/summary'), null, 2); } catch(e){ document.getElementById('usage').textContent = String(e); }
  try { document.getElementById('alerts').textContent = JSON.stringify(await get('/api/alerts'), null, 2); } catch(e){ document.getElementById('alerts').textContent = String(e); }
  try { document.getElementById('tasks').textContent = JSON.stringify(await get('/api/tasks'), null, 2); } catch(e){ document.getElementById('tasks').textContent = String(e); }
}
refresh();
setInterval(refresh, 5000);
</script>
</body>
</html>`;
