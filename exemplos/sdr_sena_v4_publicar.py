# Exemplo com dados fictícios do SDR SENA V4.
# Não use leads reais. A chave vem de JARVIS_BOT_KEY (ou JARVIS_BOT_KEY_SDR_SENA_V4).
#
#   set JARVIS_BASE_URL=http://127.0.0.1:47991
#   set JARVIS_BOT_ID=sdr-sena-v4
#   set JARVIS_BOT_KEY=...
#   python exemplos/sdr_sena_v4_publicar.py

import os
import sys
import time

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(RAIZ, "clientes"))

from jarvis_publicar import PublicadorJarvis, snapshot_sdr_sena_v4  # noqa: E402


def main() -> None:
    if not os.environ.get("JARVIS_BOT_KEY") and os.environ.get("JARVIS_BOT_KEY_SDR_SENA_V4"):
        os.environ["JARVIS_BOT_KEY"] = os.environ["JARVIS_BOT_KEY_SDR_SENA_V4"]
    os.environ.setdefault("JARVIS_BOT_ID", "sdr-sena-v4")
    pub = PublicadorJarvis(spool=os.path.join(RAIZ, ".jarvis-spool-sdr-teste.jsonl"))
    pub.iniciar()
    dados = snapshot_sdr_sena_v4(
        leads_coletados=12,
        fila_disparo=4,
        disparados=8,
        agendados_dia=2,
        funil={
            "coletado": 12,
            "fila": 4,
            "disparado": 8,
            "respondeu": 3,
            "agendado": 2,
        },
        status="ativo",
    )
    pub.snapshot(dados)
    pub.publicar("status", {"status": "ativo", "fila_disparo": 4})
    time.sleep(4)
    pub.parar(flush=True)
    print("lote de teste enviado")


if __name__ == "__main__":
    main()
