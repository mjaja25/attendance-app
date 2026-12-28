import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const OUT_DIR = path.resolve(process.cwd(), "out");
const PORT = Number(process.env.PORT || 3000);
const HOST = (process.env.HOST || "127.0.0.1").trim() || "127.0.0.1";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co blob: data:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

if (!fs.existsSync(OUT_DIR)) {
  console.error("Missing out/ directory. Run `npm run build` first.");
  process.exit(1);
}

const OUT_REAL = fs.realpathSync(OUT_DIR);

function isInsideOutRoot(targetPath) {
  return targetPath === OUT_REAL || targetPath.startsWith(`${OUT_REAL}${path.sep}`);
}

function checkRealContainedFile(candidatePath) {
  if (!fs.existsSync(candidatePath)) {
    return { status: "missing", realPath: null };
  }
  const stat = fs.lstatSync(candidatePath);
  if (stat.isDirectory()) {
    return { status: "directory", realPath: null };
  }
  const realPath = fs.realpathSync(candidatePath);
  if (!isInsideOutRoot(realPath)) {
    return { status: "forbidden", realPath: null };
  }
  const realStat = fs.statSync(realPath);
  if (!realStat.isFile()) {
    return { status: "missing", realPath: null };
  }
  return { status: "ok", realPath };
}

function resolveFilePath(rawUrl) {
  const rawPathname = String(rawUrl || "/").split("?")[0] || "/";
  let decodedPath = "";
  try {
    decodedPath = decodeURIComponent(rawPathname);
  } catch {
    return { status: 400, filePath: null };
  }

  if (decodedPath.includes("\0")) {
    return { status: 400, filePath: null };
  }

  const posixPath = decodedPath.replace(/\\/g, "/");
  if (!posixPath.startsWith("/")) {
    return { status: 400, filePath: null };
  }

  const segments = posixPath.split("/");
  if (segments.some((seg) => seg === ".." || seg === ".")) {
    return { status: 403, filePath: null };
  }

  const relativeTarget =
    posixPath === "/" ? "index.html" : posixPath.replace(/^\/+/, "");
  const candidate = path.resolve(OUT_REAL, relativeTarget);
  if (!isInsideOutRoot(candidate)) {
    return { status: 403, filePath: null };
  }

  for (const probe of [
    candidate,
    `${candidate}.html`,
    path.join(candidate, "index.html"),
  ]) {
    if (!isInsideOutRoot(probe)) {
      return { status: 403, filePath: null };
    }
    const check = checkRealContainedFile(probe);
    if (check.status === "forbidden") {
      return { status: 403, filePath: null };
    }
    if (check.status === "ok" && check.realPath) {
      return { status: 200, filePath: check.realPath };
    }
  }

  return { status: 404, filePath: null };
}

function applySecurityHeaders(res) {
  res.setHeader("Content-Security-Policy", CSP_HEADER);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  );
}

function sendPlainError(res, status, message, isHead) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(message),
  });
  if (isHead) {
    res.end();
  } else {
    res.end(message);
  }
}

const server = http.createServer((req, res) => {
  applySecurityHeaders(res);

  const method = (req.method || "GET").toUpperCase();
  const isHead = method === "HEAD";
  if (method !== "GET" && !isHead) {
    res.setHeader("Allow", "GET, HEAD");
    sendPlainError(res, 405, "Method Not Allowed", false);
    return;
  }

  const resolved = resolveFilePath(req.url || "/");
  if (resolved.status === 400) {
    sendPlainError(res, 400, "Bad Request", isHead);
    return;
  }
  if (resolved.status === 403) {
    sendPlainError(res, 403, "Forbidden", isHead);
    return;
  }

  if (resolved.status !== 200 || !resolved.filePath) {
    const notFoundPath = path.join(OUT_REAL, "404.html");
    const notFoundCheck = checkRealContainedFile(notFoundPath);
    if (notFoundCheck.status === "ok" && notFoundCheck.realPath) {
      const nfStat = fs.statSync(notFoundCheck.realPath);
      res.writeHead(404, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(nfStat.size),
      });
      if (isHead) {
        res.end();
        return;
      }
      const stream = fs.createReadStream(notFoundCheck.realPath);
      stream.on("error", () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
      return;
    }
    sendPlainError(res, 404, "Not Found", isHead);
    return;
  }

  const filePath = resolved.filePath;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";

  if (path.basename(filePath) === "sw.js") {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Service-Worker-Allowed", "/");
  }

  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(stat.size),
  });
  if (isHead) {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) {
      sendPlainError(res, 500, "Internal Server Error", false);
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(
    `Static production server ready on http://${HOST}:${PORT} (serving out/)`
  );
});
