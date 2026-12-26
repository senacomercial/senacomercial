// Configuração da ponte Pré-vendas. Tudo vem de variáveis de ambiente.
// Integração desligada por padrão. Modo de teste é o padrão.

function env(nome, padrao) {
  const v = process.env[nome];
  if (v == null || String(v).trim() === '') return padrao;
  return String(v).trim();
}

function flagLigada(nome) {
  return env(nome, '0') === '1';
}

function ativoPorAmbiente() {
  return flagLigada('JARVIS_PREVENDAS_ATIVO');
}

function modo() {
  const m = env('JARVIS_PREVENDAS_MODO', 'teste').toLowerCase();
  return m === 'producao' ? 'producao' : 'teste';
}

function enviosReaisLiberados() {
  return modo() === 'producao' && flagLigada('JARVIS_PREVENDAS_ENVIOS_REAIS');
}

function soDigitos(n) {
  return String(n || '').replace(/\D/g, '');
}

function numerosTeste() {
  return env('JARVIS_PREVENDAS_NUMEROS_TESTE', '')
    .split(/[,\s;]+/)
    .map(soDigitos)
    .filter(Boolean);
}

function numeroPermitido(telefone) {
  if (enviosReaisLiberados()) return true;
  const d = soDigitos(telefone);
  if (!d) return false;
  return numerosTeste().indexOf(d) >= 0;
}

function evolutionUrl() {
  return env('EVOLUTION_API_URL', '').replace(/\/$/, '');
}

function evolutionKey() {
  return env('EVOLUTION_API_KEY', '');
}

function evolutionConfigurado() {
  return Boolean(evolutionUrl() && evolutionKey());
}

function webhookKey() {
  return env('JARVIS_PREVENDAS_WEBHOOK_KEY', '');
}

function botKey() {
  return env('JARVIS_PREVENDAS_BOT_KEY', '');
}

function envBotId(botId) {
  return String(botId || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

function chaveDoBot(botId) {
  const id = String(botId || '');
  if (!id) return '';
  const mapa = env('JARVIS_PREVENDAS_BOT_KEYS', '');
  if (mapa) {
    try {
      const obj = JSON.parse(mapa);
      if (obj && typeof obj === 'object' && obj[id]) return String(obj[id]).trim();
    } catch (e) {}
  }
  const especifica = env('JARVIS_PREVENDAS_BOT_KEY_' + envBotId(id), '');
  if (especifica) return especifica;
  // Legado: a chave única só autentica o SDR SENA V4, nunca outro bot.
  if (id === 'sdr-sena-v4') return botKey();
  return '';
}

function painelKey() {
  return env('JARVIS_PREVENDAS_KEY', '');
}

function storeKind() {
  const s = env('JARVIS_PREVENDAS_STORE', '').toLowerCase();
  if (s === 'memoria' || s === 'memory') return 'memoria';
  return 'neon';
}

function evolutionMock() {
  return flagLigada('JARVIS_PREVENDAS_EVOLUTION_MOCK');
}

module.exports = {
  env,
  flagLigada,
  ativoPorAmbiente,
  modo,
  enviosReaisLiberados,
  soDigitos,
  numerosTeste,
  numeroPermitido,
  evolutionUrl,
  evolutionKey,
  evolutionConfigurado,
  webhookKey,
  botKey,
  chaveDoBot,
  painelKey,
  storeKind,
  evolutionMock
};
