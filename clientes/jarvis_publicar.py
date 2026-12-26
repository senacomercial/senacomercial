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
#   JARVIS_SPOOL_RECUSADOS       eventos recusados preservados (padrão .jarvis-spool-recusados.jsonl)
#   JARVIS_LOTE_MAX              teto por POST (padrão 50)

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
        spool_recusados: Optional[str] = None,
        lote_max: Optional[int] = None,
        timeout: float = 15.0,
    ) -> None:
        self.base_url = (base_url or _env("JARVIS_BASE_URL")).rstrip("/")
        self.bot_id = bot_id or _env("JARVIS_BOT_ID")
        self._chave = chave or _env("JARVIS_BOT_KEY")
        self.intervalo = float(intervalo if intervalo is not None else (_env("JARVIS_LOTE_SEGUNDOS") or 3))
        self.spool = spool or _env("JARVIS_SPOOL") or ".jarvis-spool.jsonl"
        self.spool_recusados = spool_recusados or _env("JARVIS_SPOOL_RECUSADOS") or ".jarvis-spool-recusados.jsonl"
        self.lote_max = int(lote_max if lote_max is not None else (_env("JARVIS_LOTE_MAX") or 50))
        self.timeout = timeout
        self._fila: List[Dict[str, Any]] = []
        self._recusados: List[Dict[str, Any]] = []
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

    def recusados(self) -> List[Dict[str, Any]]:
        with self._lock:
            return list(self._recusados)

    def flush(self) -> Optional[Dict[str, Any]]:
        ultimo = None
        while True:
            with self._lock:
                if not self._fila:
                    return ultimo
                lote = list(self._fila[: self.lote_max])
            ultimo = self._enviar_lote(lote)
        return ultimo

    def _enviar_lote(self, lote: List[Dict[str, Any]]) -> Dict[str, Any]:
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
        resposta: Dict[str, Any] = {}
        codigo = 0
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                codigo = int(resp.status)
                resposta = json.loads(resp.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as e:
            codigo = int(e.code)
            try:
                resposta = json.loads(e.read().decode("utf-8") or "{}")
            except Exception:
                resposta = {}
            if codigo == 413 and len(lote) > 1:
                meio = max(1, len(lote) // 2)
                self._enviar_lote(lote[:meio])
                return self._enviar_lote(lote[meio:])
            if codigo != 400:
                raise RuntimeError("falha ao publicar lote: HTTP " + str(codigo)) from None
        except Exception:
            raise RuntimeError("falha ao publicar lote") from None

        ids_ok = {x.get("evento_id") for x in resposta.get("eventos") or []}
        recusados_resp = list(resposta.get("recusados") or [])
        if codigo == 400 and not recusados_resp:
            recusados_resp = [{"evento_id": x.get("evento_id"), "erro": resposta.get("erro") or "recusado"} for x in lote]
        ids_recusados = {x.get("evento_id") for x in recusados_resp if x.get("evento_id")}
        with self._lock:
            ainda = []
            for item in self._fila:
                eid = item.get("evento_id")
                if eid in ids_ok:
                    continue
                if eid in ids_recusados:
                    motivo = next((r.get("erro") for r in recusados_resp if r.get("evento_id") == eid), "recusado")
                    self._recusados.append({"evento_id": eid, "tipo": item.get("tipo"), "erro": motivo, "ts": item.get("ts")})
                    continue
                ainda.append(item)
            self._fila = ainda
            self._gravar_spool_locked()
            self._gravar_recusados_locked()
        if codigo == 400 and not ids_ok:
            raise RuntimeError("lote recusado")
        if not resposta.get("ok") and codigo != 400:
            raise RuntimeError("lote recusado")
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

    def _gravar_recusados_locked(self) -> None:
        tmp = self.spool_recusados + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            for item in self._recusados:
                fh.write(json.dumps(item, ensure_ascii=False) + "\n")
        os.replace(tmp, self.spool_recusados)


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
