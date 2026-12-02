// vite-plugins/offlineShell.js
//
// Build-only plugin that makes the site open with no network:
//  1. copies pdf.js cmaps + standard fonts into dist/pdfjs/ (so the drawing viewer
//     never needs the CDN), and
//  2. writes dist/sw.js: a service worker that precaches every file of this build
//     (index.html, JS/CSS, pdf.js worker, cmaps, icons, manifest).
//
// The worker's cache name contains a hash of the build, so every deploy installs a
// fresh copy and deletes the old one.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Never precache these (sourcemaps, the worker itself)
const SKIP = [/\.map$/, /^sw\.js$/, /^\.htaccess$/];

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

const SW_TEMPLATE = `/* Timesheet offline service worker (generated at build time; do not edit) */
const CACHE_PREFIX = "timesheet-shell-";
const CACHE = CACHE_PREFIX + "__VERSION__";
const PRECACHE = __FILES__;
const PRECACHE_SET = new Set(PRECACHE);
const SHELL = "/index.html";
// On a weak site signal, wait at most this long for the live page before using the saved one
const NAVIGATE_TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" })));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

async function cachedShell() {
  const cache = await caches.open(CACHE);
  return (await cache.match(SHELL)) || (await caches.match(SHELL));
}

async function handleNavigate(request) {
  const network = fetch(request);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAVIGATE_TIMEOUT_MS));
  try {
    const response = await Promise.race([network, timeout]);
    if (response && response.status < 500) return response;
  } catch {
    // offline / DNS failure: fall through to the saved app
  }
  const shell = await cachedShell();
  if (shell) {
    network.catch(() => {}); // a late network failure must not surface as an error
    return shell;
  }
  return network; // nothing saved yet: behave like a normal page load
}

async function cacheFirst(request, pathname) {
  const cache = await caches.open(CACHE);
  const hit = (await cache.match(pathname)) || (await caches.match(request, { ignoreSearch: true }));
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) cache.put(pathname, response.clone()).catch(() => {});
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // API is on another origin: untouched

  if (request.mode === "navigate") {
    event.respondWith(handleNavigate(request));
    return;
  }
  if (PRECACHE_SET.has(url.pathname)) {
    event.respondWith(cacheFirst(request, url.pathname));
  }
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});
`;

export default function offlineShell() {
  let outDir = "dist";
  return {
    name: "timesheet-offline-shell",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      // 1. pdf.js data files, served from our own origin
      const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
      copyDir(path.join(pdfjsRoot, "cmaps"), path.join(outDir, "pdfjs", "cmaps"));
      copyDir(path.join(pdfjsRoot, "standard_fonts"), path.join(outDir, "pdfjs", "standard_fonts"));

      // 2. service worker precaching everything in this build
      const files = listFiles(outDir)
        .filter((f) => !SKIP.some((re) => re.test(f)))
        .sort();
      const hash = crypto.createHash("sha256");
      for (const f of files) {
        hash.update(f);
        hash.update(fs.readFileSync(path.join(outDir, f)));
      }
      const version = hash.digest("hex").slice(0, 12);
      const urls = files.map((f) => "/" + f);
      const sw = SW_TEMPLATE.replace("__VERSION__", version).replace(
        "__FILES__",
        JSON.stringify(urls, null, 2)
      );
      fs.writeFileSync(path.join(outDir, "sw.js"), sw);
      const kb = files.reduce((n, f) => n + fs.statSync(path.join(outDir, f)).size, 0) / 1024;
      console.log(`[offline-shell] sw.js ${version}: ${files.length} files precached (${Math.round(kb)} KB)`);
    },
  };
}
