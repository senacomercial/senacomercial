// Bots SDR conhecidos. Richard Mix permanece suspenso por ordem do SENA.
const BOTS_INICIAIS = [
  {
    id: 'sdr-sena-v4',
    nome: 'SDR SENA V4',
    curto: 'SENA V4',
    iniciais: 'SV',
    cor: '#FFD400',
    instancia: 'sdr-sena-v4',
    suspenso: false,
    canal: 'whatsapp-web',
    nota: 'Antes chamado Comunicação WhatsApp. Opera hoje pelo WhatsApp Web no navegador.'
  },
  {
    id: 'richard-mix',
    nome: 'IA SDR Richard Mix',
    curto: 'Richard Mix',
    iniciais: 'RM',
    cor: '#4d78ff',
    instancia: 'richard-mix',
    suspenso: true,
    canal: 'suspenso',
    nota: 'Suspensa por ordem do SENA. Não reativar.'
  }
];

function botPorInstancia(bots, instancia) {
  const nome = String(instancia || '');
  return (bots || []).find(function (b) { return b.instancia === nome || b.id === nome; }) || null;
}

module.exports = { BOTS_INICIAIS, botPorInstancia };
