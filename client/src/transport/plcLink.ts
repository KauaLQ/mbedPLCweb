// Protocolo com o firmware (independe do meio de transporte).
import { NUM } from "../engine/tags";
import type { HwPwm, HwState, HwTimer, PlcMode } from "../engine/types";

// Mesmo enquadramento que o script/json_serial.py usa
export const frameProgram = (json: string) => `<START>${json}<END>`;
// Comandos curtos: RUN, STOP, RESET, STATUS, AUTORUN:0, AUTORUN:1
export const frameCommand = (cmd: string) => `<CMD>${cmd}<END>`;

// Resposta do firmware a STATUS / AUTORUN: "CFG autorun=1"
export function parseConfigLine(line: string): { autorun: boolean } | null {
  const m = /^CFG autorun=([01])$/.exec(line.trim());
  return m ? { autorun: m[1] === "1" } : null;
}

// Linha analógica do firmware (printAnalogIfChanged): "A=1200,0,0,3300" = mV de A0..A3
export function parseAnalogLine(line: string): number[] | null {
  const m = /^A=(-?\d+(?:,-?\d+)*)$/.exec(line.trim());
  if (!m) return null;
  const values = m[1].split(",").map(Number);
  return values.length === NUM.A ? values : null;
}

// Linha PWM do firmware (printPwmIfChanged): "P=1:500,0:0" = EN:duty efetivo (‰) de P0..P1
export function parsePwmLine(line: string): HwPwm[] | null {
  const m = /^P=([01]:\d+(?:,[01]:\d+)*)$/.exec(line.trim());
  if (!m) return null;
  const items = m[1].split(",").map((s) => {
    const [en, duty] = s.split(":");
    return { EN: en === "1", duty: Number(duty) };
  });
  return items.length === NUM.P ? items : null;
}

const MODES: Record<string, PlcMode> = { R: "RUN", S: "STOP", E: "ERROR" };

/**
 * Interpreta a linha de estado do firmware (printStateIfChanged):
 *   I=0100 Q=10 M=0001 T=110,000,000,000 C=2,0,0,0 S=R      (S é opcional: firmware antigo = RUN)
 * Qualquer outra coisa (log de boot, mensagens, linha cortada) devolve null.
 */
export function parseStateLine(line: string): HwState | null {
  const parts = line.trim().split(" ");
  if (parts.length !== 5 && parts.length !== 6) return null;

  const f: Record<string, string> = {};
  for (const p of parts) {
    const i = p.indexOf("=");
    if (i <= 0) return null;
    f[p.slice(0, i)] = p.slice(i + 1);
  }

  const bits = (s: string | undefined, n: number): boolean[] | null =>
    s !== undefined && new RegExp(`^[01]{${n}}$`).test(s) ? [...s].map((c) => c === "1") : null;

  const inputs = bits(f.I, NUM.I);
  const outputs = bits(f.Q, NUM.Q);
  const memory = bits(f.M, NUM.M);
  const tParts = (f.T ?? "").split(",");
  const cParts = (f.C ?? "").split(",");
  if (!inputs || !outputs || !memory || tParts.length !== NUM.T || cParts.length !== NUM.C) return null;

  const timers: HwTimer[] = [];
  for (const t of tParts) {
    if (!/^[01]{3}$/.test(t)) return null;
    timers.push({ EN: t[0] === "1", TT: t[1] === "1", DN: t[2] === "1" });
  }
  if (!cParts.every((c) => /^-?\d+$/.test(c))) return null;

  const mode = f.S === undefined ? "RUN" : MODES[f.S];
  if (!mode) return null;

  return { inputs, outputs, memory, timers, counters: cParts.map(Number), mode };
}

// ---------------- confirmação do upload ----------------
// O firmware responde em texto; a sequência de sucesso é:
//   "Programa recebido" -> "Programa validado!" -> "Dados gravados com sucesso!"
export interface UploadResult { saved: boolean | null }   // null = validado, mas sem confirmação da flash
export interface UploadWatcher {
  feed: (line: string) => void;
  arm: () => void;          // começa a contar o timeout (chamar quando o envio terminar)
  cancel: () => void;
  result: Promise<UploadResult>;
}

export function waitForUpload(timeoutMs: number): UploadWatcher {
  let feed: (line: string) => void = () => undefined;
  let arm: () => void = () => undefined;
  let cancel: () => void = () => undefined;

  const result = new Promise<UploadResult>((resolve, reject) => {
    let validated = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const details: string[] = [];

    arm = () => {
      timer = setTimeout(() => {
        if (validated) resolve({ saved: null });
        else reject(new Error("O ESP32 não respondeu ao envio. Confira se o firmware está rodando."));
      }, timeoutMs);
    };

    feed = (line) => {
      if (line.includes("Programa validado!")) { validated = true; return; }
      if (line.includes("Dados gravados com sucesso")) { clearTimeout(timer); resolve({ saved: true }); return; }
      if (line.includes("foi salvo na flash")) { clearTimeout(timer); resolve({ saved: false }); return; }
      if (line.includes("Programa inv") || line.includes("excede o tamanho") || line.includes("Timeout de recep") || line.includes("Buffer BLE estourou")) {
        clearTimeout(timer);
        const why = details.length ? details.join(" | ") : line;
        reject(new Error(`O ESP32 rejeitou o programa: ${why}`));
        return;
      }
      // guarda as mensagens de erro que antecedem "Programa inválido" (ex.: "Tag invalida ...")
      if (!line.startsWith("Programa recebido") && !line.startsWith("Scan max") && !line.startsWith("Stack livre")) {
        details.push(line);
      }
    };
    cancel = () => { clearTimeout(timer); reject(new Error("A conexão foi encerrada durante o envio.")); };
  });

  return { feed, arm, cancel, result };
}