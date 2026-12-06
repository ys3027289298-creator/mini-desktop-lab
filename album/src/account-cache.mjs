
// 本地图片缓存的账号隔离。
//
// 事故链路的第三处：查看器把缩略图写进同一个本地缓存目录，切换账号后不清，
// 新账号在缓存里能翻到上一个账号看过的图。
//
// 两种修法 prompt 都给了：切换时清空，或缓存目录按账号隔离。清空可能失败
// （进程占用、权限、磁盘 IO 错误），一旦失败边界就破了；隔离把边界做进路径本身，
// 清不清都不影响别的账号看不到你的文件。所以这里采用隔离：
//
//     <cacheRoot>/accounts/<accountSegment>/thumb/<contentKey>.bin
//
// 账号段做了字符白名单 + 哈希兜底，userId 里的 "../" 之类永远逃不出 cacheRoot。
// 缓存键复用 thumbnail 模块的 cacheKey(path, mtime, size) 语义，只在外层加账号命名空间。

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { cacheKey as thumbnailCacheKey } from '../../thumbnail/src/thumbnail.mjs';

// 把任意用户标识压成路径安全的目录段；合法的短 id 原样保留，便于排查。
export function accountSegment(userId) {
  const id = String(userId ?? '');
  if (id === '') throw new RangeError('userId is required for account cache isolation');
  if (/^[A-Za-z0-9_-]{1,64}$/.test(id) && id !== '.' && id !== '..') return id;
  return `u${crypto.createHash('sha256').update(id).digest('hex').slice(0, 24)}`;
}

export function accountCacheDir(cacheRoot, userId) {
  return path.join(String(cacheRoot), 'accounts', accountSegment(userId));
}

export function thumbnailCacheDir(cacheRoot, userId) {
  return path.join(accountCacheDir(cacheRoot, userId), 'thumb');
}

// 文件名用的摘要：输入仍是 thumbnail 模块那套 path|mtime|size 键，
// 哈希成固定长度文件名，避免管道符/超长路径/同名歧义。
export function thumbnailContentKey(request) {
  const raw = thumbnailCacheKey(
    request?.path ?? request?.imageId ?? '',
    request?.mtimeMs ?? request?.mtime ?? 0,
    request?.size ?? 0,
  );
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

export function thumbnailCachePath(cacheRoot, userId, request) {
  return path.join(thumbnailCacheDir(cacheRoot, userId), `${thumbnailContentKey(request)}.bin`);
}

// 断言路径没有逃出缓存根（防御性自检，正常输入在 accountSegment 就拦住了）。
export function assertInsideCacheRoot(cacheRoot, target) {
  const root = path.resolve(String(cacheRoot));
  const resolved = path.resolve(target);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`cache path escapes cache root: ${resolved}`);
  }
  return resolved;
}

// 落盘的账号隔离缓存。所有读写都带 userId，路径天然按账号分开。
export class AccountImageCache {
  constructor(cacheRoot, { fsImpl = fs } = {}) {
    this.cacheRoot = String(cacheRoot);
    this.fs = fsImpl;
  }

  dirFor(userId) {
    return accountCacheDir(this.cacheRoot, userId);
  }

  fileFor(userId, request) {
    const file = thumbnailCachePath(this.cacheRoot, userId, request);
    assertInsideCacheRoot(this.cacheRoot, file);
    return file;
  }

  async put(userId, request, bytes) {
    const file = this.fileFor(userId, request);
    await this.fs.mkdir(path.dirname(file), { recursive: true });
    await this.fs.writeFile(file, bytes);
    return file;
  }

  async get(userId, request) {
    try {
      return await this.fs.readFile(this.fileFor(userId, request));
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async has(userId, request) {
    try {
      await this.fs.access(this.fileFor(userId, request));
      return true;
    } catch {
      return false;
    }
  }

  async list(userId) {
    try {
      return await this.fs.readdir(thumbnailCacheDir(this.cacheRoot, userId));
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw error;
    }
  }

  // 切换账号：隔离方案下不需要删任何东西，直接进入新账号命名空间。
  // 上一个账号的文件还在它自己的目录里，新账号的读写路径根本指不过去。
  async switchTo(userId) {
    return { userId: String(userId), cacheDir: this.dirFor(userId) };
  }

  // 退出登录时的尽力清理。安全边界不依赖它：即使 rm 失败，隔离仍然成立。
  async clearAccount(userId) {
    await this.fs.rm(this.dirFor(userId), { recursive: true, force: true });
    return true;
  }
}
