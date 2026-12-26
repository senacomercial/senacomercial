# Exemplo de consumo no app desktop. Imprime eventos de teste.
#   set JARVIS_BASE_URL=http://127.0.0.1:47991
#   set JARVIS_READ_KEY=...
#   python exemplos/galisteu_sse.py

import os
import sys

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(RAIZ, "clientes"))

from jarvis_sse import ClienteFluxoJarvis  # noqa: E402


def main() -> None:
    cliente = ClienteFluxoJarvis(estado=os.path.join(RAIZ, ".jarvis-sse-seq-teste"))
    vistos = {"n": 0}

    def ao_evento(quadro):
        vistos["n"] += 1
        print(quadro.get("event"), quadro.get("id"), quadro.get("data"))
        if vistos["n"] >= 8:
            raise SystemExit(0)

    cliente.acompanhar(ao_evento)


if __name__ == "__main__":
    main()
