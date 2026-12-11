/**
 * Same-origin API client for NovelLens Admin Portal.
 * Stores Bearer token exclusively in sessionStorage (`novellens_admin_session`).
 */

const SESSION_KEY = 'novellens_admin_session';

export function getAdminToken() {
  try {
    return sessionStorage.getItem(SESSION_KEY) || '';
  } catch {
    return '';
  }
}

export function setAdminToken(token) {
  try {
    if (token) {
      sessionStorage.setItem(SESSION_KEY, String(token));
    } else {
      sessionStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearAdminToken() {
  setAdminToken('');
}

let onUnauthorizedHandler = null;
export function setOnUnauthorized(fn) {
  onUnauthorizedHandler = typeof fn === 'function' ? fn : null;
}

export async function apiRequest(path, { method = 'GET', body = null, skipAuth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getAdminToken();
  if (!skipAuth && token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });

  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (res.status === 401 && !skipAuth && onUnauthorizedHandler) {
    clearAdminToken();
    onUnauthorizedHandler();
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.code || '';
    err.data = data;
    throw err;
  }
  return data;
}

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}
