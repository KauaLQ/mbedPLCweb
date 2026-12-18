import { NUM, resolveTag } from "./tags";
import type { HwPwm, HwState, LogicNode, Output, OutputType, Program, Rung } from "./types";

export interface TimerState { EN: boolean; TT: boolean; DN: boolean; preset: number; accum: number; startTime: number }
export interface CounterState { DN: boolean; ACC: number; PRE: number; prevCU: boolean }
export interface PwmState { EN: boolean; duty: number; freq: number }   // duty em ‰ (0..1000), freq em Hz

const newTimer = (): TimerState => ({ EN: false, TT: false, DN: false, preset: 0, accum: 0, startTime: 0 });
const newCounter = (): CounterState => ({ DN: false, ACC: 0, PRE: 0, prevCU: false });
const newPwm = (): PwmState => ({ EN: false, duty: 0, freq: 0 });
const fill = <T,>(n: number, f: () => T) => Array.from({ length: n }, f);

export interface Snapshot {
  inputs: boolean[];
  analog: number[];
  outputs: boolean[];
  memory: boolean[];
  timers: TimerState[];
  counters: CounterState[];
  pwm: PwmState[];
  results: Map<string, boolean>;   // resultado de cada nó no último scan (para o fluxo de energia)
  scans: number;
}

/**
 * Motor de scan com a mesma semântica do firmware:
 *  1. snapshot das entradas  2. lógica sobre as imagens  3. escrita das saídas.
 * - estado de borda (R_TRIG/F_TRIG) é por nó e o primeiro scan só memoriza;
 * - OP avalia todos os filhos (sem short-circuit);
 * - uma troca de programa zera todo o estado.
 */
export class PlcEngine {
  program: Program = { lines: [] };

  // entradas físicas (o painel de I/O escreve aqui)
  inputs = fill(NUM.I, () => false);
  analog = fill(NUM.A, () => 0);

  private inputImage = fill(NUM.I, () => false);
  private analogImage = fill(NUM.A, () => 0);
  private outputs = fill(NUM.Q, () => false);
  private memory = fill(NUM.M, () => false);
  private timers = fill(NUM.T, newTimer);
  private counters = fill(NUM.C, newCounter);
  private pwms = fill(NUM.P, newPwm);
  private edges = new Map<string, { prev: boolean; primed: boolean }>();
  private results = new Map<string, boolean>();
  private scans = 0;
  private now = 0;

  load(program: Program) {
    this.program = program;
    this.reset();
  }

  reset() {
    this.outputs = fill(NUM.Q, () => false);
    this.memory = fill(NUM.M, () => false);
    this.timers = fill(NUM.T, newTimer);
    this.counters = fill(NUM.C, newCounter);
    this.pwms = fill(NUM.P, newPwm);
    this.edges.clear();
    this.results = new Map();
    this.scans = 0;
  }

  scan(now: number) {
    this.now = Math.floor(now);   // ms inteiros (performance.now() é fracionário)
    this.inputImage = [...this.inputs];       // 1. snapshot
    this.analogImage = [...this.analog];
    const results = new Map<string, boolean>();
    this.results = results;
    for (const rung of this.program.lines) this.executeRung(rung);   // 2. lógica
    this.scans++;                             // 3. saídas já estão em this.outputs / this.pwms
  }

  /**
   * Modo online: em vez de simular, copia o estado reportado pelo hardware.
   * O firmware só informa EN/TT/DN dos timers e o ACC dos contadores, então:
   *  - o ACC do timer é interpolado aqui (conta desde que o TT subiu);
   *  - o DN do contador é deduzido (ACC > 0 e ACC >= PRE);
   *  - preset e frequência do PWM vêm das instruções do programa do editor.
   * O PWM (EN e duty efetivo) vem da linha P= (`pwm`); as analógicas já foram copiadas para `this.analog`.
   * `evaluate` = true reavalia a lógica (só para colorir o fluxo de energia, nenhuma saída é executada);
   * false só atualiza os tempos e pode ser chamado a cada 100 ms sem gerar bordas.
   */
  mirror(hw: HwState, now: number, evaluate: boolean, pwm: HwPwm[] | null = null) {
    this.now = Math.floor(now);
    const ins = this.instructions();

    this.inputs = [...hw.inputs];
    this.inputImage = [...hw.inputs];
    this.outputs = [...hw.outputs];
    this.memory = [...hw.memory];
    this.analogImage = [...this.analog];   // analógicas vêm da linha A= (já copiadas para this.analog)

    hw.timers.forEach((h, i) => {
      const t = this.timers[i];
      if (h.TT && !t.TT) t.startTime = this.now;
      t.EN = h.EN; t.TT = h.TT; t.DN = h.DN;
      const info = ins.timers.get(i);
      t.preset = info?.preset ?? 0;
      t.accum = h.TT ? this.now - t.startTime : h.DN && info?.type === "TON" ? t.preset : 0;
    });

    hw.counters.forEach((acc, i) => {
      const c = this.counters[i];
      c.ACC = acc;
      c.PRE = ins.counters.get(i) ?? 0;
      c.DN = c.ACC > 0 && c.ACC >= c.PRE;
    });

    this.pwms.forEach((p, i) => {
      p.EN = pwm?.[i]?.EN ?? false;
      p.duty = pwm?.[i]?.duty ?? 0;
      p.freq = ins.pwms.get(i) ?? 0;
    });

    if (evaluate) {
      this.results = new Map();
      if (hw.mode === "RUN") {
        for (const rung of this.program.lines) this.evaluate(rung.logic);
        this.scans++;
      } else {              // STOP/ERRO: lógica parada e saídas desligadas, sem energia nos trilhos
        this.edges.clear();
        this.scans = 0;
      }
    }
  }

  // Tipo e preset de cada timer/contador e frequência de cada PWM, lidos do programa do editor
  private instructions() {
    const timers = new Map<number, { type: OutputType; preset: number }>();
    const counters = new Map<number, number>();
    const pwms = new Map<number, number>();
    for (const rung of this.program.lines) {
      for (const o of rung.outputs) {
        const idx = parseInt(o.pin.slice(1), 10);
        if (o.type === "TON" || o.type === "TOF") timers.set(idx, { type: o.type, preset: o.preset ?? 0 });
        else if (o.type === "CTU") counters.set(idx, o.preset ?? 0);
        else if (o.type === "PWM") pwms.set(idx, o.freq ?? 0);
      }
    }
    return { timers, counters, pwms };
  }

  snapshot(): Snapshot {
    return {
      inputs: [...this.inputs],
      analog: [...this.analog],
      outputs: [...this.outputs],
      memory: [...this.memory],
      // ACC só para exibição: limitado ao preset (como num CLP real); o motor usa o valor bruto
      timers: this.timers.map((t) => ({ ...t, accum: Math.min(t.accum, t.preset) })),
      counters: this.counters.map((c) => ({ ...c })),
      pwm: this.pwms.map((p) => ({ ...p })),
      results: new Map(this.results),
      scans: this.scans,
    };
  }

  // ---------------- tags ----------------
  private readBool(name: string): boolean {
    const t = resolveTag(name);
    if (!t) return false;
    switch (t.kind) {
      case "I": return this.inputImage[t.index];
      case "Q": return this.outputs[t.index];
      case "M": return this.memory[t.index];
      case "T": return t.field === "EN" ? this.timers[t.index].EN
                     : t.field === "TT" ? this.timers[t.index].TT
                     : t.field === "DN" ? this.timers[t.index].DN : false;
      case "C": return t.field === "DN" && this.counters[t.index].DN;
      case "P": return t.field === "EN" && this.pwms[t.index].EN;
      default: return false;
    }
  }

  private readValue(name: string): number {
    const t = resolveTag(name);
    if (!t) return 0;
    switch (t.kind) {
      case "const": return t.value;
      case "A": return this.analogImage[t.index];
      case "T": return t.field === "ACC" ? this.timers[t.index].accum : t.field === "PRE" ? this.timers[t.index].preset : 0;
      case "C": return t.field === "ACC" ? this.counters[t.index].ACC : t.field === "PRE" ? this.counters[t.index].PRE : 0;
      case "P": return t.field === "DUTY" ? this.pwms[t.index].duty : 0;
      default: return 0;
    }
  }

  private write(name: string, value: boolean) {
    const t = resolveTag(name);
    if (!t) return;
    if (t.kind === "Q") this.outputs[t.index] = value;
    else if (t.kind === "M") this.memory[t.index] = value;
  }

  // ---------------- lógica ----------------
  private edge(id: string, pin: string, rising: boolean): boolean {
    const cur = this.readBool(pin);
    let st = this.edges.get(id);
    if (!st) { st = { prev: false, primed: false }; this.edges.set(id, st); }
    const hit = st.primed && (rising ? !st.prev && cur : st.prev && !cur);
    st.prev = cur;
    st.primed = true;
    return hit;
  }

  private evaluate(n: LogicNode): boolean {
    let v = false;
    switch (n.type) {
      case "CONTACT": { const b = this.readBool(n.pin); v = n.mode === "NC" ? !b : b; break; }
      case "R_TRIG": v = this.edge(n.id, n.pin, true); break;
      case "F_TRIG": v = this.edge(n.id, n.pin, false); break;
      case "COMPARE": {
        const l = this.readValue(n.left), r = this.readValue(n.right);
        v = n.op === ">" ? l > r : n.op === "<" ? l < r : n.op === ">=" ? l >= r
          : n.op === "<=" ? l <= r : n.op === "==" ? l === r : l !== r;
        break;
      }
      case "OP": {
        v = n.op === "AND";
        for (const c of n.nodes) {               // sempre avalia todos os filhos
          const cv = this.evaluate(c);
          v = n.op === "AND" ? v && cv : v || cv;
        }
        break;
      }
    }
    this.results.set(n.id, v);
    return v;
  }

  private executeRung(rung: Rung) {
    const result = this.evaluate(rung.logic);
    for (const o of rung.outputs) this.executeOutput(o, result);
  }

  private executeOutput(o: Output, result: boolean) {
    const idx = parseInt(o.pin.slice(1), 10);
    switch (o.type) {
      case "COIL": this.write(o.pin, result); break;
      case "SET": if (result) this.write(o.pin, true); break;
      case "RESET": if (result) this.write(o.pin, false); break;
      case "TON": this.ton(idx, result, o.preset ?? 0); break;
      case "TOF": this.tof(idx, result, o.preset ?? 0); break;
      case "CTU": this.ctu(idx, result, o.preset ?? 0); break;
      case "PWM": this.pwm(idx, result, o); break;
      case "RES_TIMER": if (result) this.timers[idx] = newTimer(); break;
      case "RES_COUNTER": if (result) { this.counters[idx].ACC = 0; this.counters[idx].DN = false; } break;
    }
  }

  private ton(i: number, cond: boolean, preset: number) {
    const t = this.timers[i];
    t.preset = preset;
    if (cond) {
      if (!t.EN) { t.EN = true; t.startTime = this.now; }
      t.accum = this.now - t.startTime;
      if (t.accum >= t.preset) { t.DN = true; t.TT = false; }
      else { t.TT = true; t.DN = false; }
    } else {
      t.EN = false; t.TT = false; t.DN = false; t.accum = 0;
    }
  }

  private tof(i: number, cond: boolean, preset: number) {
    const t = this.timers[i];
    t.preset = preset;
    if (cond) {
      t.EN = true; t.DN = true; t.TT = false; t.accum = 0;
    } else if (t.EN) {
      if (!t.TT) { t.startTime = this.now; t.TT = true; }
      t.accum = this.now - t.startTime;
      if (t.accum >= t.preset) { t.DN = false; t.TT = false; t.EN = false; }
    }
  }

  private ctu(i: number, cond: boolean, preset: number) {
    const c = this.counters[i];
    c.PRE = preset;
    if (cond && !c.prevCU) {
      c.ACC++;
      if (c.ACC >= c.PRE) c.DN = true;
    }
    c.prevCU = cond;
  }

  // Mesma conta do firmware: duty‰ = valor * 1000 / max (truncado), limitado a 0..1000.
  // Linha falsa: desabilitado, duty efetivo 0.
  private pwm(i: number, cond: boolean, o: Output) {
    const p = this.pwms[i];
    const permille = Math.trunc((this.readValue(o.duty ?? "0") * 1000) / (o.max ?? 1000));
    p.freq = o.freq ?? 0;
    p.EN = cond;
    p.duty = cond ? Math.min(1000, Math.max(0, permille)) : 0;
  }
}