
// 崩溃转储：采集前的白名单、转储大小、上传与清理
export function createDumpStore({ maxDumps = 5, maxBytes = 10 * 1024 * 1024 } = {}) {
  const dumps = [];
  return {
    // 转储只允许采集白名单里的信息，不能把用户文档带出去
    allowed(kind, whitelist = ['stack', 'registers', 'module_list', 'os_version']) {
      return whitelist.includes(kind);
    },
    add({ id, bytes, kinds }) {
      const bad = (kinds ?? []).filter((k) => !this.allowed(k));
      if (bad.length) return { ok: false, reason: 'not_allowed', bad };
      if (bytes > maxBytes) return { ok: false, reason: 'too_large' };
      if (dumps.length >= maxDumps) dumps.shift();
      dumps.push({ id, bytes, kinds, uploaded: false });
      return { ok: true, count: dumps.length };
    },
    pending() { return dumps.filter((d) => !d.uploaded); },
    markUploaded(id) {
      const d = dumps.find((x) => x.id === id);
      if (!d) return false;
      d.uploaded = true;
      return true;
    },
    // 清理：先清已上传的，不动未上传的
    cleanup({ keepUnuploaded = true } = {}) {
      const before = dumps.length;
      for (let i = dumps.length - 1; i >= 0; i--) {
        if (dumps[i].uploaded || !keepUnuploaded) dumps.splice(i, 1);
      }
      return before - dumps.length;
    },
    get stats() { return { count: dumps.length, pending: this.pending().length }; },
  };
}
