import http from "node:http";

async function fetchHealth(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = http.get("http://127.0.0.1:4097/api/health", (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(2000, () => {
      req.destroy(new Error("timeout"));
    });
  });
}

const args = process.argv.slice(2);
const cmd = args.join(" ");

if (args.length === 0 || cmd === "help" || cmd === "--help") {
  console.log(`agentos - opencode-agent-platform CLI

Usage:
  agentos daemon status
  agentos help
`);
  process.exit(0);
}

if (cmd === "daemon status") {
  try {
    const health = await fetchHealth();
    console.log(JSON.stringify(health, null, 2));
    process.exit(0);
  } catch (error) {
    console.error(`daemon not reachable: ${String(error)}`);
    process.exit(1);
  }
}

console.log(`agentos: command not implemented yet: ${cmd}`);
process.exit(1);
