// Append-only audit log of admin actions.
export function createAuditService({ db, clock }) {
  const insert = db.prepare(
    `INSERT INTO audit_log (admin_id, action, target_type, target_id, payload_json, ip, created_at)
     VALUES (@adminId, @action, @targetType, @targetId, @payload, @ip, @createdAt)`,
  );

  /**
   * @param {{ adminId: number, action: string, targetType?: string|null, targetId?: number|null,
   *           payload?: unknown, ip?: string|null }} e
   */
  function log(e) {
    const info = insert.run({
      adminId: e.adminId,
      action: e.action,
      targetType: e.targetType ?? null,
      targetId: e.targetId ?? null,
      payload: e.payload === undefined ? null : JSON.stringify(e.payload),
      ip: e.ip ?? null,
      createdAt: clock.now(),
    });
    return Number(info.lastInsertRowid);
  }

  /**
   * @param {{ adminId?: number, action?: string, targetType?: string, targetId?: number,
   *           from?: number, to?: number, page?: number, pageSize?: number }} f
   */
  function list(f = {}) {
    const where = [];
    const params = {};
    if (f.adminId) (where.push('a.admin_id = @adminId'), (params.adminId = f.adminId));
    if (f.action) (where.push('a.action = @action'), (params.action = f.action));
    if (f.targetType) (where.push('a.target_type = @targetType'), (params.targetType = f.targetType));
    if (f.targetId) (where.push('a.target_id = @targetId'), (params.targetId = f.targetId));
    if (f.from) (where.push('a.created_at >= @from'), (params.from = f.from));
    if (f.to) (where.push('a.created_at < @to'), (params.to = f.to));
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pageSize = f.pageSize ?? 50;
    const page = f.page ?? 1;
    const total = db.prepare(`SELECT COUNT(*) FROM audit_log a ${whereSql}`).pluck().get(params);
    const items = db
      .prepare(
        `SELECT a.id, a.admin_id AS adminId, u.username AS adminUsername, a.action, a.target_type AS targetType,
                a.target_id AS targetId, a.payload_json AS payloadJson, a.ip, a.created_at AS createdAt
           FROM audit_log a JOIN users u ON u.id = a.admin_id
           ${whereSql} ORDER BY a.id DESC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize })
      .map(({ payloadJson, ...r }) => ({ ...r, payload: payloadJson ? JSON.parse(payloadJson) : null }));
    return { items, total, page, pageSize };
  }

  return { log, list };
}
