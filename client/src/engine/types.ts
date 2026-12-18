// Modelo do programa: mesmas chaves do JSON do firmware (lines / logic / outputs).
// Só existem na interface (o firmware nunca recebe): `id`, `comment` e `symbols`.

export type Mode = "NO" | "NC";
export type CmpOp = ">" | "<" | ">=" | "<=" | "==" | "!=";

export interface ContactNode { id: string; type: "CONTACT"; pin: string; mode: Mode }
export interface TrigNode    { id: string; type: "R_TRIG" | "F_TRIG"; pin: string }
export interface CompareNode { id: string; type: "COMPARE"; left: string; op: CmpOp; right: string }
export interface OpNode      { id: string; type: "OP"; op: "AND" | "OR"; nodes: LogicNode[] }
export type LogicNode = ContactNode | TrigNode | CompareNode | OpNode;

export type OutputType =
  | "COIL" | "SET" | "RESET"
  | "TON" | "TOF" | "CTU"
  | "PWM"
  | "RES_TIMER" | "RES_COUNTER";

// PWM: freq em Hz; duty = constante ("500") ou tag de valor ("A0"), em ‰ após a escala:
// duty‰ = valor * 1000 / max (max padrão 1000), limitado a 0..1000.
export interface Output {
  id: string; type: OutputType; pin: string;
  preset?: number;
  freq?: number; duty?: string; max?: number;
}
export interface Rung   { id: string; logic: LogicNode; outputs: Output[]; comment?: string }
// symbols: nome simbólico por tag base ("I0" -> "Partida"); vale também para T0.DN, T0.ACC...
export interface Program { lines: Rung[]; symbols?: Record<string, string> }

// ---------------- estado real do hardware (modo online) ----------------
// Vem da linha de log do firmware: I=0100 Q=1000 M=0001 T=110,000,000,000 C=2,0,0,0 S=R
export type PlcMode = "RUN" | "STOP" | "ERROR";
export interface HwTimer { EN: boolean; TT: boolean; DN: boolean }
export interface HwState {
  inputs: boolean[];
  outputs: boolean[];
  memory: boolean[];
  timers: HwTimer[];
  counters: number[];     // ACC de cada contador
  mode: PlcMode;          // S=R/S/E (firmware antigo, sem S, é tratado como RUN)
}

// Linha própria do firmware: P=1:500,0:0 -> EN e duty efetivo (‰) de P0..P1
export interface HwPwm { EN: boolean; duty: number }