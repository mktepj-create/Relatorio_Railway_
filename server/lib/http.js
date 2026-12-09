// Utilitários HTTP: erros com mensagem amigável, wrapper assíncrono, validação e log.

export class AppError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const notFound = (what = 'Registro') => new AppError(404, `${what} não encontrado.`);
export const badRequest = (msg, extra) => new AppError(400, msg, extra);
export const conflict = (msg, extra) => new AppError(409, msg, extra);

export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    const where = first?.path?.join('.') || '';
    throw badRequest(`Dados inválidos${where ? ` em "${where}"` : ''}: ${first?.message || 'verifique os campos'}.`);
  }
  return r.data;
}

export function log(level, msg, extra = {}) {
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, msg, at: new Date().toISOString(), ...extra }));
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: err.message, ...err.extra });
  }
  if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Arquivo ou conteúdo grande demais.' });
  }
  log('error', 'unhandled', { path: req.path, method: req.method, error: err?.message, stack: err?.stack?.split('\n').slice(0, 6).join(' | ') });
  res.status(500).json({ error: 'Erro interno. A ação não foi concluída; tente novamente. Se persistir, verifique o registro de erros.' });
}

export const ip = (req) => req.ip || req.socket?.remoteAddress || null;
