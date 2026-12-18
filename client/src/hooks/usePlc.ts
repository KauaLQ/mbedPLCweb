import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { logicKey } from "../editor/serialize";
import { PlcEngine, type Snapshot } from "../engine/plc";
import type { HwPwm, HwState, Program } from "../engine/types";

export const SCAN_MS = 10;       // mesmo período do firmware
const UI_EVERY = 3;              // atualiza a tela a cada 3 scans (~30 ms)
const MIRROR_MS = 100;           // online: só os tempos dos timers mudam entre linhas de estado

/**
 * Simulador local (online = false) ou espelho do hardware (online = true).
 * Online, o loop de scan fica parado e o estado vem de `hw` (linha de estado do firmware),
 * `hwAnalog` (linha A=, em mV) e `hwPwm` (linha P=, EN e duty em ‰).
 * A simulação só reinicia quando a LÓGICA muda: comentários e nomes de tags não zeram o estado.
 */
export function usePlc(
  program: Program, online: boolean, hw: HwState | null, hwAnalog: number[] | null, hwPwm: HwPwm[] | null,
) {
  const engine = useRef<PlcEngine>(new PlcEngine()).current;
  const [running, setRunning] = useState(true);
  const [snap, setSnap] = useState<Snapshot>(() => engine.snapshot());

  const programRef = useRef(program);
  useEffect(() => { programRef.current = program; });
  const key = useMemo(() => logicKey(program), [program]);

  // Programa novo (ou editado): o estado é zerado, como no firmware
  useEffect(() => {
    engine.load(programRef.current);
    setSnap(engine.snapshot());
  }, [engine, key]);

  // Entrar ou sair do modo online: limpa entradas, analógicas e estado para não misturar simulação com hardware
  useEffect(() => {
    engine.inputs = engine.inputs.map(() => false);
    engine.analog = engine.analog.map(() => 0);
    engine.reset();
    setSnap(engine.snapshot());
  }, [engine, online]);

  // Simulação local
  useEffect(() => {
    if (!running || online) return;
    let n = 0;
    const id = setInterval(() => {
      engine.scan(performance.now());
      if (++n % UI_EVERY === 0) setSnap(engine.snapshot());
    }, SCAN_MS);
    return () => clearInterval(id);
  }, [engine, running, online]);

  // Espelho do hardware: reavalia a cada linha de estado/analógica/PWM e atualiza os tempos a cada 100 ms
  useEffect(() => {
    if (!online || !hw) return;
    if (hwAnalog) engine.analog = [...hwAnalog];
    engine.mirror(hw, performance.now(), true, hwPwm);
    setSnap(engine.snapshot());
    const id = setInterval(() => {
      engine.mirror(hw, performance.now(), false, hwPwm);
      setSnap(engine.snapshot());
    }, MIRROR_MS);
    return () => clearInterval(id);
  }, [engine, online, hw, hwAnalog, hwPwm, key]);

  const setInput = useCallback((i: number, v: boolean) => {
    engine.inputs[i] = v;
    setSnap(engine.snapshot());
  }, [engine]);

  const setAnalog = useCallback((i: number, v: number) => {
    engine.analog[i] = v;
    setSnap(engine.snapshot());
  }, [engine]);

  const run = useCallback(() => setRunning(true), []);
  const stop = useCallback(() => {
    setRunning(false);
    engine.reset();
    setSnap(engine.snapshot());
  }, [engine]);

  return { snap, running, run, stop, setInput, setAnalog };
}