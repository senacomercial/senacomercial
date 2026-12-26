# Testes dos clientes Python com servidor mock e dados fictícios.
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(RAIZ, "clientes"))

from jarvis_publicar import PublicadorJarvis, snapshot_sdr_sena_v4  # noqa: E402
from jarvis_sse import ClienteFluxoJarvis  # noqa: E402

PORTA = 47992
BASE = "http://127.0.0.1:%d" % PORTA
CHAVE_SDR = "bot-sdr-ficticia-teste"
CHAVE_LEITURA = "leitura-ficticia-teste"


def esperar_saude(timeout=8):
    fim = time.time() + timeout
    while time.time() < fim:
        try:
            with urllib.request.urlopen(BASE + "/api/jarvis/saude", timeout=1) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("mock nao subiu")


class TestClientesTempoReal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        env = os.environ.copy()
        env["PORTA"] = str(PORTA)
        env["JARVIS_TEMPO_REAL_ATIVO"] = "1"
        env["JARVIS_TEMPO_REAL_POLL_MS"] = "1000"
        env["JARVIS_TEMPO_REAL_STREAM_MS"] = "3500"
        cls.proc = subprocess.Popen(
            ["node", os.path.join(RAIZ, "tests-fase3", "servidor-mock.js")],
            cwd=RAIZ,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        esperar_saude()

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=3)
        except Exception:
            cls.proc.kill()

    def test_publicador_agrupa_e_sse_recebe(self):
        spool = tempfile.NamedTemporaryFile(delete=False, suffix=".jsonl")
        spool.close()
        estado = tempfile.NamedTemporaryFile(delete=False)
        estado.close()
        pub = PublicadorJarvis(
            base_url=BASE,
            bot_id="sdr-sena-v4",
            chave=CHAVE_SDR,
            intervalo=0.4,
            spool=spool.name,
        )
        dados = snapshot_sdr_sena_v4(3, 1, 2, 1, {"coletado": 3, "fila": 1, "disparado": 2, "agendado": 1}, "ativo")
        eid = pub.snapshot(dados, evento_id="teste-py-sdr-0001")
        self.assertEqual(eid, "teste-py-sdr-0001")
        pub.publicar("status", {"status": "ativo"}, evento_id="teste-py-sdr-0002")
        resposta = pub.flush()
        self.assertTrue(resposta["ok"])
        self.assertEqual(resposta["gravados"], 2)
        repetido = pub.flush()
        self.assertIsNone(repetido)

        cliente = ClienteFluxoJarvis(base_url=BASE, chave=CHAVE_LEITURA, estado=estado.name, timeout=8)
        snap = cliente.snapshots()
        self.assertEqual(snap["bots"]["sdr-sena-v4"]["dados"]["leads_coletados"], 3)
        cliente.ultimo_seq = max(0, int(snap.get("cursor_seq") or 0) - 2)
        vistos = []

        def ao_evento(quadro):
            vistos.append(quadro)

        inicio = time.time()

        def parar():
            return (
                any(q.get("event") == "reconectar" for q in vistos)
                or any(q.get("event") == "snapshot" for q in vistos)
                or (time.time() - inicio) > 12
            )

        cliente.acompanhar(ao_evento, parar=parar, recuperar_snapshot=False)
        tipos = [q.get("event") for q in vistos]
        self.assertIn("ola", tipos)
        self.assertTrue(any(q.get("event") == "snapshot" for q in vistos))
        bruto = json.dumps(vistos)
        self.assertNotIn(CHAVE_SDR, bruto)
        self.assertNotIn(CHAVE_LEITURA, bruto)
        os.unlink(spool.name)
        os.unlink(estado.name)

    def test_lote_com_51_eventos_nao_trava(self):
        spool = tempfile.NamedTemporaryFile(delete=False, suffix=".jsonl")
        spool.close()
        pub = PublicadorJarvis(
            base_url=BASE, bot_id="sdr-sena-v4", chave=CHAVE_SDR, spool=spool.name, lote_max=50
        )
        for i in range(51):
            pub.publicar("status", {"status": "ativo", "n": i}, evento_id="teste-py-lote-%04d" % i)
        resposta = pub.flush()
        self.assertTrue(resposta["ok"])
        self.assertEqual(pub.flush(), None)
        with open(spool.name, "r", encoding="utf-8") as fh:
            resto = [ln for ln in fh if ln.strip()]
        self.assertEqual(resto, [])
        os.unlink(spool.name)

    def test_evento_invalido_nao_trava_os_validos(self):
        spool = tempfile.NamedTemporaryFile(delete=False, suffix=".jsonl")
        spool.close()
        recusados = tempfile.NamedTemporaryFile(delete=False, suffix=".jsonl")
        recusados.close()
        pub = PublicadorJarvis(
            base_url=BASE,
            bot_id="sdr-sena-v4",
            chave=CHAVE_SDR,
            spool=spool.name,
            spool_recusados=recusados.name,
        )
        pub.publicar("status", {"status": "ativo"}, evento_id="teste-py-ok-antes")
        pub.publicar("status", {"status": "ativo", "telefone": "11900000000"}, evento_id="teste-py-ruim-01")
        pub.publicar("status", {"status": "pausado"}, evento_id="teste-py-ok-depois")
        pub.flush()
        self.assertEqual(pub.flush(), None)
        ids_recusados = [x["evento_id"] for x in pub.recusados()]
        self.assertEqual(ids_recusados, ["teste-py-ruim-01"])
        with open(recusados.name, "r", encoding="utf-8") as fh:
            bruto = fh.read()
        self.assertIn("teste-py-ruim-01", bruto)
        self.assertNotIn("11900000000", bruto)
        pub.publicar("status", {"status": "ativo"}, evento_id="teste-py-ok-seguinte")
        seguinte = pub.flush()
        self.assertTrue(seguinte["ok"])
        self.assertEqual(seguinte["gravados"], 1)
        os.unlink(spool.name)
        os.unlink(recusados.name)

    def test_primeira_conexao_usa_cursor_seq(self):
        estado = tempfile.NamedTemporaryFile(delete=False)
        estado.close()
        cliente = ClienteFluxoJarvis(base_url=BASE, chave=CHAVE_LEITURA, estado=estado.name)
        snap = cliente.snapshots()
        self.assertIn("cursor_seq", snap)
        vistos = []

        def ao_evento(quadro):
            vistos.append(quadro)

        cliente.acompanhar(ao_evento, parar=lambda: len(vistos) >= 1, recuperar_snapshot=True)
        self.assertEqual(vistos[0]["event"], "snapshot_inicial")
        with open(estado.name, "r", encoding="utf-8") as fh:
            gravado = int(fh.read().strip() or 0)
        self.assertEqual(gravado, int(snap["cursor_seq"]))
        os.unlink(estado.name)

    def test_chave_nao_vai_na_url(self):
        pub = PublicadorJarvis(base_url=BASE, bot_id="sdr-sena-v4", chave=CHAVE_SDR, spool=tempfile.mktemp())
        self.assertNotIn(CHAVE_SDR, pub.base_url)
        cliente = ClienteFluxoJarvis(base_url=BASE, chave=CHAVE_LEITURA, estado=tempfile.mktemp())
        self.assertNotIn(CHAVE_LEITURA, cliente.base_url)


if __name__ == "__main__":
    unittest.main()
