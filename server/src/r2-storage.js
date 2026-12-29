/**
 * Zero-dependency Cloudflare R2 (S3-compatible) client using Node.js crypto (AWS SigV4) + fetch.
 */
import crypto from 'node:crypto';

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function getR2Config(serverConfig = {}) {
  let accountId = String(serverConfig.r2AccountId ?? process.env.R2_ACCOUNT_ID ?? '').trim();
  // Support pasting either raw 32-char Account ID or full S3 endpoint URL
  accountId = accountId
    .replace(/^https?:\/\//i, '')
    .replace(/\.r2\.cloudflarestorage\.com.*$/i, '')
    .replace(/\/.*$/, '')
    .trim();
  const accessKeyId = String(
    serverConfig.r2AccessKeyId ?? process.env.R2_ACCESS_KEY_ID ?? process.env.R2_ACCESS_KEY ?? ''
  ).trim();
  const secretAccessKey = String(
    serverConfig.r2SecretAccessKey ?? process.env.R2_SECRET_ACCESS_KEY ?? ''
  ).trim();
  const bucket = String(serverConfig.r2Bucket ?? process.env.R2_BUCKET ?? 'novellens-ai').trim() || 'novellens-ai';

  return {
    enabled: Boolean(accountId && accessKeyId && secretAccessKey && bucket),
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    host: accountId ? `${accountId}.r2.cloudflarestorage.com` : ''
  };
}

export async function signedR2Request({ method = 'GET', path = '/', query = '', body = '', contentType = '', config }) {
  const cfg = config?.host ? config : getR2Config(config);
  if (!cfg.enabled) {
    throw new Error('R2 chưa được cấu hình đủ R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY.');
  }

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body || '');
  const canonicalPath = path.startsWith('/') ? path : `/${path}`;

  const headersToSign = {
    host: cfg.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate
  };
  if (contentType) headersToSign['content-type'] = contentType;

  const sortedKeys = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalPath,
    query,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n');

  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, 'auto');
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const url = `https://${cfg.host}${canonicalPath}${query ? `?${query}` : ''}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    return await fetch(url, {
      method: method.toUpperCase(),
      headers: { ...headersToSign, Authorization: authorization },
      body: body || undefined,
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function checkR2Health(config) {
  const cfg = config?.host ? config : getR2Config(config);
  if (!cfg.enabled) {
    return {
      ok: false,
      configured: false,
      bucket: cfg.bucket,
      error: 'Thiếu R2_ACCOUNT_ID, R2_ACCESS_KEY_ID hoặc R2_SECRET_ACCESS_KEY trên Render.'
    };
  }
  const t0 = Date.now();
  const resp = await signedR2Request({
    method: 'GET',
    path: `/${cfg.bucket}`,
    query: 'list-type=2&max-keys=1',
    config: cfg
  });
  const latencyMs = Date.now() - t0;
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    return {
      ok: false,
      configured: true,
      bucket: cfg.bucket,
      httpStatus: resp.status,
      latencyMs,
      error: `R2 HTTP ${resp.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`
    };
  }
  return {
    ok: true,
    configured: true,
    bucket: cfg.bucket,
    httpStatus: resp.status,
    latencyMs
  };
}

export function buildR2AudioObjectKey(userId, chapterKey, chunkIndex) {
  const chapHash = sha256Hex(String(chapterKey || ''));
  return `audio/u_${Number(userId) || 0}/${chapHash}/${Number(chunkIndex) || 0}.bin`;
}

export function buildR2AudioPrefix(userId, chapterKey) {
  const chapHash = sha256Hex(String(chapterKey || ''));
  return `audio/u_${Number(userId) || 0}/${chapHash}/`;
}

export function buildR2UrlIndexKey(userId, sourceUrl) {
  const cleanUrl = String(sourceUrl || '').split('#')[0].trim();
  const urlHash = sha256Hex(cleanUrl);
  return `audio/u_${Number(userId) || 0}/by-url/${urlHash}.json`;
}

export function extractUrlAndVoiceFromChapterKey(chapterKey) {
  const raw = String(chapterKey || '').trim();
  const firstSep = raw.indexOf('::');
  const lastSep = raw.lastIndexOf('::');
  if (firstSep < 0 || lastSep <= firstSep) {
    return { sourceUrl: '', voice: '' };
  }
  return {
    sourceUrl: raw.slice(firstSep + 2, lastSep).split('#')[0].trim(),
    voice: raw.slice(lastSep + 2).trim()
  };
}

function encodeRfc3986(str) {
  return encodeURIComponent(String(str || '')).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export async function listR2Objects({ prefix = '', maxKeys = 200, config }) {
  const cfg = config?.host ? config : getR2Config(config);
  if (!cfg.enabled) return { ok: false, keys: [], error: 'R2 disabled' };
  const safeMax = Math.max(1, Math.min(1000, Number(maxKeys) || 200));
  const safePrefix = String(prefix || '').replace(/^\/+/, '');
  // AWS SigV4 requires canonical query parameters sorted alphabetically by name
  const query = `list-type=2&max-keys=${safeMax}&prefix=${encodeRfc3986(safePrefix)}`;
  const resp = await signedR2Request({
    method: 'GET',
    path: `/${cfg.bucket}`,
    query,
    config: cfg
  });
  if (!resp.ok) return { ok: false, keys: [], httpStatus: resp.status };
  const xml = await resp.text();
  const keys = [];
  const re = /<Key>([^<]+)<\/Key>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    keys.push(m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  }
  return { ok: true, keys };
}

export async function putR2Object({ key, buffer, contentType = 'audio/mpeg', config }) {
  const cfg = config?.host ? config : getR2Config(config);
  if (!cfg.enabled) return { ok: false, error: 'R2 disabled' };
  const safeKey = String(key || '').replace(/^\/+/, '');
  const resp = await signedR2Request({
    method: 'PUT',
    path: `/${cfg.bucket}/${safeKey}`,
    body: buffer,
    contentType,
    config: cfg
  });
  return { ok: resp.ok, httpStatus: resp.status };
}

export async function getR2Object({ key, config }) {
  const cfg = config?.host ? config : getR2Config(config);
  if (!cfg.enabled) return { ok: false, error: 'R2 disabled' };
  const safeKey = String(key || '').replace(/^\/+/, '');
  const resp = await signedR2Request({
    method: 'GET',
    path: `/${cfg.bucket}/${safeKey}`,
    config: cfg
  });
  if (!resp.ok) return { ok: false, httpStatus: resp.status };
  const buf = Buffer.from(await resp.arrayBuffer());
  const contentType = (resp.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
  return { ok: true, buffer: buf, contentType };
}

export async function deleteR2Object({ key, config }) {
  const cfg = config?.host ? config : getR2Config(config);
  if (!cfg.enabled) return { ok: false, error: 'R2 disabled' };
  const safeKey = String(key || '').replace(/^\/+/, '');
  const resp = await signedR2Request({
    method: 'DELETE',
    path: `/${cfg.bucket}/${safeKey}`,
    config: cfg
  });
  return { ok: resp.ok || resp.status === 204 || resp.status === 404, httpStatus: resp.status };
}
