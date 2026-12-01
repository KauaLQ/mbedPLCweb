import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_PROGRAM_BYTES } from "../editor/serialize";
import type { HwState } from "../engine/types";
import { frameProgram, parseStateLine, waitForUpload, type UploadWatcher } from "../transport/plcLink";
import { errorMessage, type Transport } from "../transport/transport";

export type LinkStatus = "offline" | "connecting" | "online";

const READY_TIMEOUT_MS = 2500;    // abrir a porta reinicia o ESP32: espera o primeiro estado ou esse tempo
const UPLOAD_TIMEOUT_MS = 5000;
const MAX_LOG = 150;

/** Conexão com o PLC real: estado, log serial e envio de programa. Não conhece Web Serial, só `Transport`. */
export function useHardware(transport: Transport) {
  const [status, setStatus] = useState<LinkStatus>("offline");
  const [hw, setHw] = useState<HwState | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deployed, setDeployed] = useState<string | null>(null);   // último JSON confirmado pelo ESP32

  const watcher = useRef<UploadWatcher | null>(null);
  const readyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const offLine = transport.onLine((line) => {
      const state = parseStateLine(line);
      if (state) {
        setHw(state);
        setStatus((s) => (s === "connecting" ? "online" : s));   // 1º estado = firmware pronto
        return;
      }
      setLog((l) => [...l.slice(-(MAX_LOG - 1)), line]);
      watcher.current?.feed(line);
    });

    const offClose = transport.onClose(({ abrupt, reason }) => {
      window.clearTimeout(readyTimer.current);
      watcher.current?.cancel();
      setStatus("offline");
      setHw(null);
      setDeployed(null);
      if (abrupt) setError(reason);
    });

    return () => {
      offLine();
      offClose();
      void transport.disconnect();
    };
  }, [transport]);

  const connect = useCallback(async () => {
    setError(null);
    setNotice(null);
    setHw(null);
    setStatus("connecting");
    try {
      await transport.connect();
      readyTimer.current = window.setTimeout(
        () => setStatus((s) => (s === "connecting" ? "online" : s)),
        READY_TIMEOUT_MS,
      );
    } catch (e) {
      setStatus("offline");
      setError(errorMessage(e));
    }
  }, [transport]);

  const disconnect = useCallback(() => transport.disconnect(), [transport]);

  const upload = useCallback(async (json: string) => {
    if (status !== "online" || uploading) return;
    if (new TextEncoder().encode(json).length > MAX_PROGRAM_BYTES) {
      setError(`Programa maior que ${MAX_PROGRAM_BYTES} bytes.`);
      return;
    }
    setError(null);
    setNotice(null);
    setUploading(true);
    const w = waitForUpload(UPLOAD_TIMEOUT_MS);
    w.result.catch(() => undefined);      // o erro é tratado abaixo; evita aviso de rejeição não tratada
    watcher.current = w;
    try {
      await transport.write(frameProgram(json));
      w.arm();                             // a resposta do firmware só vale depois do envio completo
      const r = await w.result;
      setDeployed(json);
      setNotice(r.saved === false
        ? "Programa ativo no ESP32, mas não foi gravado na flash."
        : "Programa enviado e ativo no ESP32.");
    } catch (e) {
      w.cancel();                          // para o timer se a falha foi no envio
      setError(errorMessage(e));
    } finally {
      watcher.current = null;
      setUploading(false);
    }
  }, [transport, status, uploading]);

  const clearLog = useCallback(() => setLog([]), []);

  return { status, hw, log, error, notice, uploading, deployed, connect, disconnect, upload, clearLog };
}