const cfg = require('./pre-vendas-config');
const memoria = require('./pre-vendas-memoria');
const neon = require('./pre-vendas-db');

function store() {
  if (cfg.storeKind() === 'memoria') return memoria;
  return neon;
}

function armazenamentoConfigurado() {
  if (cfg.storeKind() === 'memoria') return true;
  return neon.armazenamentoConfigurado();
}

module.exports = { store, armazenamentoConfigurado, memoria, neon };
