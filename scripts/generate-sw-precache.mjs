import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT_DIR = process.cwd();
const OUT_DIR = path.resolve(ROOT_DIR, "out");
const SW_TEMPLATE_PATH = path.resolve(ROOT_DIR, "public", "sw.js");
const SW_OUT_PATH = path.resolve(OUT_DIR, "sw.js");

const START_MARKER = "// __SW_BUILD_CONFIG_START__";
const END_MARKER = "// __SW_BUILD_CONFIG_END__";

function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function toPosixUrl(filePath) {
  const rel = path.relative(OUT_DIR, filePath).split(path.sep).join("/");
  return `/${rel}`;
}

function main() {
  if (!fs.existsSync(OUT_DIR)) {
    console.error("Missing out/ directory. Run `next build` first.");
    process.exit(1);
  }
  if (!fs.existsSync(SW_TEMPLATE_PATH)) {
    console.error("Missing public/sw.js template.");
    process.exit(1);
  }

  const allFiles = walkFiles(OUT_DIR);
  const precacheSet = new Set();
  const hash = crypto.createHash("sha256");

  for (const filePath of allFiles.sort()) {
    const urlPath = toPosixUrl(filePath);
    if (
      urlPath === "/sw.js" ||
      urlPath === "/_headers" ||
      urlPath === "/404.html" ||
      urlPath === "/404.txt" ||
      urlPath === "/_not-found.html" ||
      urlPath === "/_not-found.txt"
    ) {
      continue;
    }

    const isStaticAsset = urlPath.startsWith("/_next/static/");
    const isIcon = urlPath.startsWith("/icons/");
    const isManifest = urlPath === "/manifest.webmanifest";
    const isRscTxt = urlPath.endsWith(".txt");
    const isHtml = urlPath.endsWith(".html");

    if (!isStaticAsset && !isIcon && !isManifest && !isRscTxt && !isHtml) {
      continue;
    }

    let routeUrl = urlPath;
    if (isHtml) {
      if (urlPath === "/index.html") {
        routeUrl = "/";
      } else if (urlPath.endsWith("/index.html")) {
        routeUrl = urlPath.slice(0, -"/index.html".length);
      } else {
        routeUrl = urlPath.slice(0, -".html".length);
      }
    }

    precacheSet.add(routeUrl);
    hash.update(routeUrl);
    hash.update(fs.readFileSync(filePath));
  }

  const precacheUrls = Array.from(precacheSet).sort((a, b) => {
    const priority = (u) =>
      u === "/"
        ? 0
        : u.startsWith("/_next/static/")
          ? 2
          : u.endsWith(".txt")
            ? 1
            : 3;
    const pDiff = priority(a) - priority(b);
    return pDiff !== 0 ? pDiff : a.localeCompare(b);
  });

  const buildHash = hash.digest("hex").slice(0, 12);
  const cacheName = `mtc-attendance-${buildHash}`;

  const template = fs.readFileSync(SW_TEMPLATE_PATH, "utf8");
  const startIdx = template.indexOf(START_MARKER);
  const endIdx = template.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    console.error("Could not locate SW build config markers in public/sw.js");
    process.exit(1);
  }

  const generatedHeader = [
    START_MARKER,
    `const CACHE_NAME = ${JSON.stringify(cacheName)};`,
    `const PRECACHE_URLS = ${JSON.stringify(precacheUrls, null, 2)};`,
    END_MARKER,
  ].join("\n");

  const finalSw =
    template.slice(0, startIdx) +
    generatedHeader +
    template.slice(endIdx + END_MARKER.length);

  fs.writeFileSync(SW_OUT_PATH, finalSw, "utf8");
  console.log(
    `Generated out/sw.js (${cacheName}) with ${precacheUrls.length} precached URLs.`
  );
}

main();
