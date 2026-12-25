// Log seguro das falhas do Jarvis: mensagem e codigo, sem tokens, headers ou connection string.

function redigir(texto) {
  return String(texto || '')
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(JARVIS_DATABASE_URL|DATABASE_URL|BLOB_READ_WRITE_TOKEN)\s*[=:]\s*\S+/gi, '$1=[redacted]');
}

function logFalhaJarvis(contexto, e) {
  const code = (e && (e.code || (e.sourceError && e.sourceError.code) || e.statusCode)) || '';
  const msg = redigir((e && e.message) ? e.message : 'erro');
  console.error('[jarvis]', String(contexto || 'falha'), code, msg);
}

module.exports = { logFalhaJarvis, redigir };
