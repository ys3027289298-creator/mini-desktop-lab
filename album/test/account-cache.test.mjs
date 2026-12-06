
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  accountSegment,
  accountCacheDir,
  thumbnailCacheDir,
  thumbnailContentKey,
  thumbnailCachePath,
  assertInsideCacheRoot,
  AccountImageCache,
} from '../src/account-cache.mjs';

const request = { path: '/remote/club/img_01.jpg', mtimeMs: 1_796_000_000_000, size: 180 * 1024 };

async function tempRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'album-cache-test-'));
}

test('账号段：合法短 id 原样保留，非法/穿越 id 哈希成安全段', () => {
  assert.equal(accountSegment('u_zhang'), 'u_zhang');
  assert.equal(accountSegment('user-123'), 'user-123');
  assert.throws(() => accountSegment(''), /required/);
  const traversal = accountSegment('../../etc/passwd');
  assert.ok(!traversal.includes('/') && !traversal.includes('..'));
  assert.match(traversal, /^u[0-9a-f]{24}$/);
  const email = accountSegment('zhang@example.com');
  assert.match(email, /^u[0-9a-f]{24}$/);
  // 同一 id 稳定，不同 id 不同段。
  assert.equal(accountSegment('zhang@example.com'), accountSegment('zhang@example.com'));
  assert.notEqual(accountSegment('a@x.com'), accountSegment('b@x.com'));
  // '.' 与 '..' 不是合法目录段，走哈希兜底，结果里不含点号或分隔符。
  for (const tricky of ['.', '..', 'a/b', 'a\\b', '..%2f..']) {
    const seg = accountSegment(tricky);
    assert.match(seg, /^u[0-9a-f]{24}$/);
    assert.ok(!seg.includes('.') && !seg.includes('/') && !seg.includes('\\'));
  }
});

test('缓存目录按账号分开，且都在 cacheRoot/accounts 下', () => {
  const root = '/data/cache';
  assert.equal(accountCacheDir(root, 'u_a'), path.join(root, 'accounts', 'u_a'));
  assert.equal(thumbnailCacheDir(root, 'u_a'), path.join(root, 'accounts', 'u_a', 'thumb'));
  const pa = thumbnailCachePath(root, 'u_a', request);
  const pb = thumbnailCachePath(root, 'u_b', request);
  assert.notEqual(pa, pb);
  assert.ok(pa.includes(path.join('accounts', 'u_a', 'thumb')));
  assert.ok(pa.endsWith('.bin'));
});

test('缓存键摘要稳定且随 mtime/size 变化', () => {
  const k1 = thumbnailContentKey(request);
  assert.equal(k1, thumbnailContentKey({ ...request }));
  assert.notEqual(k1, thumbnailContentKey({ ...request, mtimeMs: request.mtimeMs + 1 }));
  assert.notEqual(k1, thumbnailContentKey({ ...request, size: request.size + 1 }));
  assert.match(k1, /^[0-9a-f]{32}$/);
});

test('assertInsideCacheRoot 拦住逃出根目录的路径', () => {
  const root = '/data/cache';
  assert.doesNotThrow(() => assertInsideCacheRoot(root, path.join(root, 'accounts', 'u_a', 'x.bin')));
  assert.throws(() => assertInsideCacheRoot(root, '/etc/passwd'), /escapes cache root/);
});

test('落盘隔离：A 写入的缩略图 B 读不到、has 为 false、目录为空', async () => {
  const root = await tempRoot();
  try {
    const cache = new AccountImageCache(root);
    await cache.put('u_member_zhang', request, Buffer.from('zhang-thumb-bytes'));

    assert.equal((await cache.get('u_member_zhang', request)).toString(), 'zhang-thumb-bytes');
    assert.equal(await cache.get('u_alice', request), null);
    assert.equal(await cache.has('u_member_zhang', request), true);
    assert.equal(await cache.has('u_alice', request), false);

    const zhangFiles = await cache.list('u_member_zhang');
    const aliceFiles = await cache.list('u_alice');
    assert.equal(zhangFiles.length, 1);
    assert.deepEqual(aliceFiles, []);

    // 物理路径上 B 的文件确实不存在，A 的文件在 A 的账号目录里。
    const aFile = cache.fileFor('u_member_zhang', request);
    const bFile = cache.fileFor('u_alice', request);
    assert.ok((await fs.stat(aFile)).isFile());
    await assert.rejects(fs.stat(bFile), /ENOENT/);
    assert.ok(path.resolve(bFile).startsWith(path.resolve(root)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('切换账号不删旧账号文件：隔离不依赖清空，切回旧账号仍可读', async () => {
  const root = await tempRoot();
  try {
    const cache = new AccountImageCache(root);
    await cache.put('u_member_zhang', request, Buffer.from('zhang-data'));
    const switched = await cache.switchTo('u_alice');
    assert.equal(switched.userId, 'u_alice');
    assert.ok(switched.cacheDir.includes(path.join('accounts', 'u_alice')));

    // 新账号视角什么都没有；旧账号文件原样还在。
    assert.equal(await cache.get('u_alice', request), null);
    assert.equal((await cache.get('u_member_zhang', request)).toString(), 'zhang-data');
    assert.equal((await cache.list('u_member_zhang')).length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('clearAccount 只清目标账号，不碰其他账号（尽力清理也不能越界）', async () => {
  const root = await tempRoot();
  try {
    const cache = new AccountImageCache(root);
    await cache.put('u_a', request, Buffer.from('a'));
    await cache.put('u_b', request, Buffer.from('b'));
    await cache.clearAccount('u_a');
    assert.equal(await cache.get('u_a', request), null);
    assert.equal((await cache.get('u_b', request)).toString(), 'b');
    assert.deepEqual(await cache.list('u_a'), []);
    assert.equal((await cache.list('u_b')).length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('缓存目录不存在时 list/get 走 ENOENT 兜底，不抛', async () => {
  const root = await tempRoot();
  try {
    const cache = new AccountImageCache(path.join(root, 'never-created'));
    assert.deepEqual(await cache.list('u_nobody'), []);
    assert.equal(await cache.get('u_nobody', request), null);
    assert.equal(await cache.has('u_nobody', request), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
