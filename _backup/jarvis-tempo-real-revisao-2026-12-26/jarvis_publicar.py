# Cliente simples para os bots publicarem dados no Jarvis.
# Agrupa eventos e envia em lote. A chave fica só em variável de ambiente
# e vai no header Authorization, nunca na URL.
#
# Variáveis:
#   JARVIS_BASE_URL              ex.: https://senacomercial.vercel.app
#   JARVIS_BOT_ID                ex.: sdr-sena-v4
#   JARVIS_BOT_KEY               chave de escrita deste bot
#   JARVIS_LOTE_SEGUNDOS         intervalo do lote (padrão 3)
#   JARVIS_SPOOL                 arquivo local da fila (padrão .jarvis-spool.jsonl)

from __future__ import annotations

import json
import os
import threading
import time
import uuid
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional


def _env(nome: str, padrao: str = "") -> str:
    return str(os.environ.get(nome, padrao) or "").strip()


class PublicadorJarvis:
    def __init__(
        self,
        base_url: Optional[str] = None,
        bot_id: Optional[str] = None,
        chave: Optional[str] = None,
        intervalo: Optional[float] = None,
        spool: Optional[str] = None,
        timeout: float = 15.0,
    ) -> None:
        self.base_url = (base_url or _env("JARVIS_BASE_URL")).rstrip("/")
        self.bot_id = bot_id or _env("JARVIS_BOT_ID")
        self._chave = chave or _env("JARVIS_BOT_KEY")
        self.intervalo = float(intervalo if intervalo is not None else (_env("JARVIS_LOTE_SEGUNDOS") or 3))
        self.spool = spool or _env("JARVIS_SPOOL") or ".jarvis-spool.jsonl"
        self.timeout = timeout
        self._fila: List[Dict[str, Any]] = []
        self._lock = threading.Lock()
        self._parar = threading.Event()
        self._thread: Optional[threading.Thread] = None
        if not self.base_url or not self.bot_id or not self._chave:
            raise RuntimeError("configure JARVIS_BASE_URL, JARVIS_BOT_ID e JARVIS_BOT_KEY")
        self._carregar_spool()

    def iniciar(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._parar.clear()
        self._thread = threading.Thread(target=self._loop, name="jarvis-lote", daemon=True)
        self._thread.start()

    def parar(self, flush: bool = True) -> None:
        self._parar.set()
        if self._thread:
            self._thread.join(timeout=self.intervalo + 2)
        if flush:
            self.flush()

    def publicar(self, tipo: str, dados: Dict[str, Any], evento_id: Optional[str] = None) -> str:
        item = {
            "evento_id": evento_id or str(uuid.uuid4()),
            "tipo": tipo,
            "dados": dados,
            "ts": int(time.time() * 1000),
        }
        with self._lock:
            if any(x["evento_id"] == item["evento_id"] for x in self._fila):
                return item["evento_id"]
            self._fila.append(item)
            self._gravar_spool_locked()
        return item["evento_id"]

    def snapshot(self, dados: Dict[str, Any], evento_id: Optional[str] = None) -> str:
        return self.publicar("snapshot", dados, evento_id=evento_id)

    def flush(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            lote = list(self._fila)
        if not lote:
            return None
        lote_id = str(uuid.uuid4())
        corpo = json.dumps({"bot": self.bot_id, "lote_id": lote_id, "eventos": lote}).encode("utf-8")
        req = urllib.request.Request(
            self.base_url + "/api/jarvis/eventos",
            data=corpo,
            method="POST",
            headers={
                "Authorization": "Bearer " + self._chave,
                "Content-Type": "application/json; charset=utf-8",
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                bruto = resp.read().decode("utf-8")
                resposta = json.loads(bruto or "{}")
        except urllib.error.HTTPError as e:
            # Mantém a fila: o próximo flush reenvia com os mesmos evento_id.
            raise RuntimeError("falha ao publicar lote: HTTP " + str(e.code)) from None
        except Exception:
            raise RuntimeError("falha ao publicar lote") from None
        if not resposta.get("ok"):
            raise RuntimeError("lote recusado")
        ids_ok = {x.get("evento_id") for x in resposta.get("eventos") or []}
        with self._lock:
            self._fila = [x for x in self._fila if x["evento_id"] not in ids_ok]
            self._gravar_spool_locked()
        return resposta

    def _loop(self) -> None:
        while not self._parar.wait(self.intervalo):
            try:
                self.flush()
            except Exception:
                pass

    def _carregar_spool(self) -> None:
        if not os.path.exists(self.spool):
            return
        try:
            with open(self.spool, "r", encoding="utf-8") as fh:
                for linha in fh:
                    linha = linha.strip()
                    if not linha:
                        continue
                    item = json.loads(linha)
                    if item.get("evento_id"):
                        self._fila.append(item)
        except Exception:
            pass

    def _gravar_spool_locked(self) -> None:
        tmp = self.spool + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            for item in self._fila:
                fh.write(json.dumps(item, ensure_ascii=False) + "\n")
        os.replace(tmp, self.spool)


def snapshot_sdr_sena_v4(
    leads_coletados: int,
    fila_disparo: int,
    disparados: int,
    agendados_dia: int,
    funil: Dict[str, int],
    status: str,
) -> Dict[str, Any]:
    return {
        "leads_coletados": int(leads_coletados),
        "fila_disparo": int(fila_disparo),
        "disparados": int(disparados),
        "agendados_dia": int(agendados_dia),
        "funil": {str(k): int(v) for k, v in funil.items()},
        "status": str(status),
    }
