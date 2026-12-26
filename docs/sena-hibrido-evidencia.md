# Evidência dos testes — arquitetura híbrida

Comando:

```bash
npm test
```

Resultado em 2026-12-26, só com Drive simulado, store em memória e dados fictícios de `exemplos/cofre-ficticio/`:

- Node: 48 testes, 46 ok, 2 pulados (Postgres local indisponível nesta máquina), 0 falha
- Python: 5 testes, ok

Os 14 testes novos cobrem:

- recurso desligado por padrão (`404`)
- `/api/jarvis/saude` inalterado
- parser financeiro, MRR, a receber, atrasadas e lançamento cancelado
- recusa de skill fora do escopo
- carga inicial
- chave geral sem acesso ao financeiro
- mensagens, disparos e respostas idempotentes
- webhook autenticado, evento repetido e token inválido
- evento fora de ordem
- lixeira e `_backup` marcam inativo sem apagar
- conferência com aviso e sem escrita no Drive
- lock de concorrência
- criação e renovação do canal
- migração aditiva

Nenhuma migração foi executada no Neon real. Nenhum webhook da conta real foi ativado.
