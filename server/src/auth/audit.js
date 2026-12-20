/**
 * 审计日志写入。
 * 审计写失败不应让业务操作失败（否则数据库抖动会导致无法派单），但必须留下错误日志。
 */
export function createAudit(repo, log) {
  return async function audit(req, { action, target = null, ok = true, detail = {}, actor } = {}) {
    const u = actor ?? req?.currentUser ?? null
    try {
      await repo.addAudit({
        actorId: u?.id ?? null,
        actorName: u?.name ?? u?.username ?? null,
        role: u?.role ?? null,
        action,
        target,
        ok,
        ip: req?.ip ?? null,
        detail,
      })
    } catch (e) {
      log.error({ err: e, action, target }, '审计日志写入失败')
    }
  }
}
