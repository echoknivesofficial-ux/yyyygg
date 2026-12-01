"use strict";

// Grade 8 Sports Poll server. No external dependencies, just Node.js 14+.
// Run with:  node server.js

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;

// Behind a proxy (Render, Railway, Nginx, Cloudflare, etc.) the real visitor IP
// is in X-Forwarded-For. Render sets RENDER=true automatically, so this is on there.
const TRUST_PROXY = process.env.TRUST_PROXY === "true" || process.env.RENDER === "true";

// Origin(s) allowed to call this API from a browser. "*" allows any site.
// To lock it down, set ALLOWED_ORIGIN to your frontend URL, e.g. https://yourname.github.io
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";

const SECTIONS = ["Irigaray", "Franco", "Alfieri", "Oliveira", "Hererro", "Rutan", "Goyeneche"];
const SPORTS = ["volleyball", "basketball"];

const DATA_FILE = path.join(__dirname, "data.json");
const HTML_FILE = path.join(__dirname, "index.html");
const SALT = "grade8-sports-poll";

// votes[sport][hashedIp] = section
let votes = {};
SPORTS.forEach((s) => (votes[s] = {}));

function loadData() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    SPORTS.forEach((s) => {
      if (raw.votes && raw.votes[s]) votes[s] = raw.votes[s];
    });
  } catch (e) {
    // First run or unreadable file: start fresh
  }
}

function saveData() {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ votes: votes }, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

function getIp(req) {
  let ip = req.socket.remoteAddress || "unknown";
  if (TRUST_PROXY) {
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) ip = String(fwd).split(",")[0].trim();
  }
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  return ip;
}

function hashIp(ip) {
  return crypto.createHash("sha256").update(SALT + ip).digest("hex");
}

function tally(sport) {
  const counts = {};
  SECTIONS.forEach((s) => (counts[s] = 0));
  Object.values(votes[sport]).forEach((section) => {
    if (counts[section] !== undefined) counts[section]++;
  });
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { results: counts, total: total };
}

// Results are only included when this visitor has already voted.
function pollFor(sport, ipHash) {
  const choice = votes[sport][ipHash];
  if (!choice) return { voted: false };
  const t = tally(sport);
  return { voted: true, choice: choice, results: t.results, total: t.total };
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = req.url.split("?")[0];
  const ipHash = hashIp(getIp(req));

  // CORS so the frontend can be hosted on a different domain
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  if (req.method === "GET" && (url === "/" || url === "/index.html")) {
    fs.readFile(HTML_FILE, (err, html) => {
      if (err) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        return res.end("index.html not found");
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(html);
    });
    return;
  }

  if (req.method === "GET" && url === "/api/status") {
    const polls = {};
    SPORTS.forEach((s) => (polls[s] = pollFor(s, ipHash)));
    return sendJson(res, 200, { sections: SECTIONS, polls: polls });
  }

  if (req.method === "POST" && url === "/api/vote") {
    let body;
    try {
      body = JSON.parse(await readBody(req, 2048));
    } catch (e) {
      return sendJson(res, 400, { error: "Invalid request." });
    }

    const sport = body && body.sport;
    const section = body && body.section;

    if (SPORTS.indexOf(sport) === -1 || SECTIONS.indexOf(section) === -1) {
      return sendJson(res, 400, { error: "Invalid sport or section." });
    }

    if (votes[sport][ipHash]) {
      return sendJson(res, 409, {
        error: "This network has already voted for " + sport + ".",
        alreadyVoted: true,
      });
    }

    votes[sport][ipHash] = section;
    try {
      saveData();
    } catch (e) {
      delete votes[sport][ipHash];
      return sendJson(res, 500, { error: "Could not save your vote. Try again." });
    }
    return sendJson(res, 200, { ok: true, poll: pollFor(sport, ipHash) });
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

loadData();
server.listen(PORT, () => {
  console.log("Grade 8 Sports Poll running at http://localhost:" + PORT);
});
