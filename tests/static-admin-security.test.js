import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/src/app.js';
import { createInMemoryRepo } from './helpers/in-memory-repo.js';
import { isOriginAllowed } from '../server/src/security.js';

test('isOriginAllowed supports Same-Origin and blocks suffix-spoofed domains', () => {
  assert.equal(
    isOriginAllowed('https://novellens-bridge-api.onrender.com', ['chrome-extension://*'], {
      serverMode: 'cloud',
      requestHost: 'novellens-bridge-api.onrender.com'
    }),
    true
  );

  assert.equal(
    isOriginAllowed('https://app.example.com.evil.com', ['https://app.example.com*'], {
      serverMode: 'cloud',
      requestHost: 'novellens-bridge-api.onrender.com'
    }),
    false
  );

  assert.equal(
    isOriginAllowed('https://sub.example.com', ['https://*.example.com'], {
      serverMode: 'cloud',
      requestHost: 'other.com'
    }),
    true
  );
});

test('static-admin serves /admin with strict CSP and blocks traversal, null-byte, and symlink escapes', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novellens-admin-test-'));
  const secretFile = path.join(tmpRoot, 'secret.env');
  const adminDir = path.join(tmpRoot, 'admin-web');
  fs.mkdirSync(path.join(adminDir, 'js'), { recursive: true });
  fs.writeFileSync(secretFile, 'MYSQL_PASSWORD=supersecret', 'utf8');
  fs.writeFileSync(path.join(adminDir, 'index.html'), '<!doctype html><h1>Admin</h1>', 'utf8');
  fs.writeFileSync(path.join(adminDir, 'js', 'app.js'), 'console.log("ok");', 'utf8');

  let symlinkCreated = false;
  try {
    fs.symlinkSync(secretFile, path.join(adminDir, 'leak.env'));
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may disallow file symlinks
  }

  const repo = createInMemoryRepo();
  const server = createAppServer(repo, {
    serverMode: 'cloud',
    serveAdminUi: true,
    adminWebDir: adminDir,
    corsAllowedOrigins: ['chrome-extension://*']
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Serves /admin with strict CSP, nosniff, X-Frame-Options, HSTS
    const indexRes = await fetch(`${baseUrl}/admin`);
    assert.equal(indexRes.status, 200);
    const csp = indexRes.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(indexRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(indexRes.headers.get('strict-transport-security'));
    assert.equal(indexRes.headers.get('access-control-allow-private-network'), null);

    // 2. Traversal vectors all blocked (400/403/404, never 200)
    const attacks = [
      '/admin/../secret.env',
      '/admin/%2e%2e/secret.env',
      '/admin/%2e%2e%2fsecret.env',
      '/admin/%252e%252e/secret.env',
      '/admin/..\\secret.env',
      '/admin/index.html%00.png'
    ];
    for (const attackPath of attacks) {
      const r = await fetch(`${baseUrl}${attackPath}`);
      assert.ok([400, 403, 404].includes(r.status), `Attack ${attackPath} returned ${r.status}`);
      const text = await r.text();
      assert.equal(text.includes('MYSQL_PASSWORD'), false);
    }

    // 3. Symlink escape blocked
    if (symlinkCreated) {
      const symRes = await fetch(`${baseUrl}/admin/leak.env`);
      assert.equal(symRes.status, 403);
      assert.equal((await symRes.text()).includes('MYSQL_PASSWORD'), false);
    }

    // 4. Same-Origin CORS allowed on /api/auth/login when Origin matches Host
    const sameOriginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl
      },
      body: JSON.stringify({ identifier: 'none', password: 'none' })
    });
    assert.equal(sameOriginRes.status, 401);
    assert.equal(sameOriginRes.headers.get('access-control-allow-origin'), baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
