# Adaptador para o app desktop da Galisteu (Python + WebView) consumir o SSE.
# A chave de leitura fica só em variável de ambiente e no header Authorization.
# Não use EventSource do navegador: ele não envia Authorization e a chave iria para a URL.
#
# Variáveis:
#   JARVIS_BASE_URL
#   JARVIS_READ_KEY
#   JARVIS_SSE_ESTADO     arquivo com o último seq (padrão .jarvis-sse-seq)

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, Iterator, Optional


def _env(nome: str, padrao: str = "") -> str:
    return str(os.environ.get(nome, padrao) or "").strip()


class ClienteFluxoJarvis:
    def __init__(
        self,
        base_url: Optional[str] = None,
        chave: Optional[str] = None,
        estado: Optional[str] = None,
        timeout: float = 310.0,
    ) -> None:
        self.base_url = (base_url or _env("JARVIS_BASE_URL")).rstrip("/")
        self._chave = chave or _env("JARVIS_READ_KEY")
        self.estado = estado or _env("JARVIS_SSE_ESTADO") or ".jarvis-sse-seq"
        self.timeout = timeout
        self.ultimo_seq = self._ler_seq()
        if not self.base_url or not self._chave:
            raise RuntimeError("configure JARVIS_BASE_URL e JARVIS_READ_KEY")

    def snapshots(self) -> Dict[str, Any]:
        return self._get_json("/api/jarvis/bots")

    def eventos_desde(self, desde: Optional[int] = None) -> Dict[str, Any]:
        seq = self.ultimo_seq if desde is None else int(desde)
        return self._get_json("/api/jarvis/eventos?desde=" + str(seq))

    def acompanhar(
        self,
        ao_evento: Callable[[Dict[str, Any]], None],
        parar: Optional[Callable[[], bool]] = None,
        recuperar_snapshot: bool = True,
    ) -> None:
        if recuperar_snapshot:
            snap = self.snapshots()
            ao_evento({"event": "snapshot_inicial", "data": snap})
            if not self.ultimo_seq:
                # cursor_seq foi lido antes dos snapshots; não use ultimo_seq da mesma resposta.
                self.ultimo_seq = int(snap.get("cursor_seq") if snap.get("cursor_seq") is not None else (snap.get("ultimo_seq") or 0))
                self._gravar_seq()
        espera = 3.0
        while True:
            if parar and parar():
                return
            try:
                for quadro in self._ler_fluxo():
                    if parar and parar():
                        return
                    if quadro.get("id"):
                        self.ultimo_seq = int(quadro["id"])
                        self._gravar_seq()
                    ao_evento(quadro)
                    if parar and parar():
                        return
                    if quadro.get("event") == "reconectar":
                        break
                    if quadro.get("event") == "resync":
                        snap = self.snapshots()
                        ao_evento({"event": "snapshot_inicial", "data": snap})
                espera = 3.0
            except (KeyboardInterrupt, SystemExit):
                raise
            except Exception:
                if parar and parar():
                    return
                time.sleep(espera)
                espera = min(espera * 2, 30.0)

    def _ler_fluxo(self) -> Iterator[Dict[str, Any]]:
        headers = {
            "Authorization": "Bearer " + self._chave,
            "Accept": "text/event-stream",
        }
        if self.ultimo_seq:
            headers["Last-Event-ID"] = str(self.ultimo_seq)
        req = urllib.request.Request(
            self.base_url + "/api/jarvis/fluxo",
            method="GET",
            headers=headers,
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            evento = {"event": "message", "data": "", "id": None}
            data_linhas = []
            while True:
                linha = resp.readline()
                if not linha:
                    break
                texto = linha.decode("utf-8").rstrip("\r\n")
                if texto == "":
                    if data_linhas or evento.get("id") or evento.get("event") != "message":
                        bruto = "\n".join(data_linhas)
                        try:
                            evento["data"] = json.loads(bruto) if bruto else None
                        except Exception:
                            evento["data"] = bruto
                        yield dict(evento)
                    evento = {"event": "message", "data": "", "id": None}
                    data_linhas = []
                    continue
                if texto.startswith(":"):
                    continue
                if texto.startswith("id:"):
                    evento["id"] = texto[3:].strip()
                elif texto.startswith("event:"):
                    evento["event"] = texto[6:].strip()
                elif texto.startswith("data:"):
                    data_linhas.append(texto[5:].lstrip())
                elif texto.startswith("retry:"):
                    continue

    def _get_json(self, caminho: str) -> Dict[str, Any]:
        req = urllib.request.Request(
            self.base_url + caminho,
            method="GET",
            headers={
                "Authorization": "Bearer " + self._chave,
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.loads(resp.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as e:
            raise RuntimeError("falha de leitura: HTTP " + str(e.code)) from None

    def _ler_seq(self) -> int:
        try:
            with open(self.estado, "r", encoding="utf-8") as fh:
                return int(str(fh.read()).strip() or 0)
        except Exception:
            return 0

    def _gravar_seq(self) -> None:
        tmp = self.estado + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(str(self.ultimo_seq))
        os.replace(tmp, self.estado)
