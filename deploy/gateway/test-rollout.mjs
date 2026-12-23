// Helpers for test-rollout.sh, run with Bun:
//   mock                        stands in for Firecrawl and counts each request id
//   load OUT STOP_FILE          POSTs through `web` until STOP_FILE exists, one connection each;
//                               STOP_FILE.slow asks for one long request
//   check LOAD STATS DEPLOYS    fails when requests were lost or reached the upstream twice
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";

const [mode, ...args] = process.argv.slice(2);
const PORT = 18080;
const SLOW_MS = 25_000;
const INTERVAL_MS = 50;
const WINDOW_MS = 5_000;

function mock() {
  const counts = {};
  http
    .createServer((request, response) => {
      if (request.url === "/stats") return response.end(JSON.stringify(counts));
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const { id, slow } = JSON.parse(body || "{}");
        if (id) counts[id] = (counts[id] ?? 0) + 1;
        setTimeout(
          () => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end('{"success":true,"data":{}}');
          },
          slow ? SLOW_MS : 20,
        );
      });
    })
    .listen(3002, "0.0.0.0");
}

// A new TCP connection per request, like the documented host nginx in front of `web`.
function post(id, slow) {
  const body = JSON.stringify({ url: "https://example.com/", id, slow });
  const octet = () => Math.floor(Math.random() * 250) + 1;
  return new Promise((resolve) => {
    const sent = Date.now();
    const finish = (status, error) => resolve({ id, slow, sent, done: Date.now(), status, error });
    const request = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        path: "/v2/scrape",
        method: "POST",
        agent: false,
        timeout: 60_000,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          connection: "close",
          // A different client address each time, to stay under the per-IP rate limit.
          "x-forwarded-for": `10.${octet()}.${octet()}.${octet()}`,
        },
      },
      (response) => {
        response.on("data", () => {});
        response.on("end", () => finish(response.statusCode));
        response.on("error", (error) => finish(0, error.message));
      },
    );
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", (error) => finish(0, error.message));
    request.end(body);
  });
}

async function load(out, stopFile) {
  const requests = [];
  const run = Date.now().toString(36);
  for (let n = 0; !existsSync(stopFile); n++) {
    requests.push(post(`${run}-${n}`, false));
    // The test asks for one long request before each deploy, so one is in flight while the
    // gateway is replaced and has finished before `web` is.
    if (existsSync(`${stopFile}.slow`)) {
      rmSync(`${stopFile}.slow`);
      requests.push(post(`${run}-slow-${n}`, true));
    }
    await Bun.sleep(INTERVAL_MS);
  }
  writeFileSync(out, JSON.stringify(await Promise.all(requests)));
}

// DEPLOYS holds one line per deploy: "start end rolledAt", with rolledAt 0 when the
// script did not report a finished roll. `--strict` allows no failed request at all.
function check(loadFile, statsFile, deploysFile, strict) {
  const records = JSON.parse(readFileSync(loadFile, "utf8"));
  const counts = JSON.parse(readFileSync(statsFile, "utf8"));
  const deploys = readFileSync(deploysFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(" ").map(Number));
  const failed = records.filter((r) => r.status !== 200);
  const problems = [];
  const allowed = new Set();
  if (!strict) {
    // Failures are tolerated only after the roll, while `web` is being replaced.
    for (const [, end, rolled] of deploys) {
      if (!rolled) continue;
      const window = failed.filter((r) => r.done >= rolled && r.done <= end + WINDOW_MS && !r.slow);
      if (!window.length) continue;
      const times = window.map((r) => r.done);
      const width = Math.max(...times) - Math.min(...times);
      console.log(`web replacement: ${window.length} failed request(s) within ${width} ms`);
      if (width <= WINDOW_MS) window.forEach((r) => allowed.add(r.id));
    }
  }
  const lost = failed.filter((r) => !allowed.has(r.id));
  if (lost.length) {
    const sample = lost.slice(0, 3).map((r) => `${r.id}:${r.status || r.error}`);
    problems.push(`${lost.length} request(s) failed, e.g. ${sample.join(", ")}`);
  }
  const twice = Object.entries(counts).filter(([, n]) => n > 1);
  if (twice.length) problems.push(`${twice.length} request(s) reached the upstream twice`);
  const missed = records.filter((r) => r.status === 200 && counts[r.id] !== 1);
  if (missed.length)
    problems.push(`${missed.length} answered request(s) never reached the upstream`);
  console.log(`requests=${records.length} failed=${failed.length} lost=${lost.length}`);
  if (problems.length) {
    console.error(`FAIL: ${problems.join("; ")}`);
    process.exit(1);
  }
}

if (mode === "mock") mock();
else if (mode === "load") await load(args[0], args[1]);
else if (mode === "check") check(args[0], args[1], args[2], args[3] === "--strict");
else throw new Error(`unknown mode: ${mode}`);
