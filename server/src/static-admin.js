/**
 * Secure static file server for NovelLens AI Web Admin Portal (/admin).
 * - Resolves admin-web directory for both repo root and Render `rootDir: server`
 * - Blocks path traversal (../, %2e%2e, %252e%252e, backslash, null bytes) & symlink escapes
 * - Applies strict CSP, X-Content-Type-Options, X-Frame-Options, and Cloud HSTS
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
});

const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function resolveAdminWebDir(customDir = '') {
  if (customDir) {
    return path.resolve(customDir);
  }
  const candidates = [
    path.resolve(__dirname, '..', '..', 'admin-web'), // repo root/admin-web
    path.resolve(__dirname, '..', 'admin-web'),       // server/admin-web
    path.resolve(process.cwd(), 'admin-web'),
    path.resolve(process.cwd(), '..', 'admin-web')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return candidates[0];
}

function sendText(res, statusCode, text, extraHeaders = {}) {
  const buf = Buffer.from(text, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(buf.length),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders
  });
  res.end(buf);
}

/**
 * Serves static files under /admin when SERVE_ADMIN_UI is enabled.
 * Returns true if the request was handled (including 400/403/404/405).
 */
export function handleAdminStaticRequest(req, res, pathname, options = {}) {
  if (pathname !== '/admin' && !pathname.startsWith('/admin/')) {
    return false;
  }

  const serverMode = options.serverMode === 'cloud' ? 'cloud' : 'local';
  const baseHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': STRICT_CSP
  };
  if (serverMode === 'cloud') {
    baseHeaders['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed', baseHeaders);
    return true;
  }

  const rootDir = resolveAdminWebDir(options.adminWebDir || '');
  let realRoot;
  try {
    realRoot = fs.realpathSync(rootDir);
  } catch {
    sendText(res, 404, 'Admin Portal assets not found.', baseHeaders);
    return true;
  }

  let rawSubpath = pathname === '/admin' ? '' : pathname.slice('/admin/'.length);
  if (rawSubpath.includes('\0') || rawSubpath.includes('\\')) {
    sendText(res, 403, 'Forbidden', baseHeaders);
    return true;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawSubpath);
  } catch {
    sendText(res, 400, 'Bad Request', baseHeaders);
    return true;
  }

  // Block double-encoded traversal or backslashes/null bytes after decoding
  if (
    decoded.includes('\0') ||
    decoded.includes('\\') ||
    decoded.includes('..') ||
    /%2e/i.test(decoded)
  ) {
    sendText(res, 403, 'Forbidden', baseHeaders);
    return true;
  }

  const normalizedRel = decoded.replace(/^\/+/, '') || 'index.html';
  const resolvedCandidate = path.resolve(realRoot, normalizedRel);
  const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  if (resolvedCandidate !== realRoot && !resolvedCandidate.startsWith(rootPrefix)) {
    sendText(res, 403, 'Forbidden', baseHeaders);
    return true;
  }

  let targetPath = resolvedCandidate;
  let stat;
  try {
    const realCandidate = fs.realpathSync(targetPath);
    if (realCandidate !== realRoot && !realCandidate.startsWith(rootPrefix)) {
      sendText(res, 403, 'Forbidden', baseHeaders);
      return true;
    }
    targetPath = realCandidate;
    stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      targetPath = path.join(targetPath, 'index.html');
      const realIndex = fs.realpathSync(targetPath);
      if (!realIndex.startsWith(rootPrefix)) {
        sendText(res, 403, 'Forbidden', baseHeaders);
        return true;
      }
      targetPath = realIndex;
      stat = fs.statSync(targetPath);
    }
  } catch {
    sendText(res, 404, 'Not Found', baseHeaders);
    return true;
  }

  if (!stat.isFile()) {
    sendText(res, 404, 'Not Found', baseHeaders);
    return true;
  }

  const ext = path.extname(targetPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = ext === '.html' ? 'no-store' : 'public, max-age=300';
  const body = fs.readFileSync(targetPath);

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Type': contentType,
    'Content-Length': String(body.length),
    'Cache-Control': cacheControl
  });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(body);
  }
  return true;
}
