import { MAX_SYMBOL_LEN, pinsForOutput, needsPreset } from "../engine/tags";
import type { ContactNode, LogicNode, Output, OutputType, Program, Rung } from "../engine/types";

export const uid = () => Math.random().toString(36).slice(2, 9);

export type Selection = { rungId: string; kind: "node" | "output"; id: string } | null;

export const newContact = (pin = "I0"): ContactNode => ({ id: uid(), type: "CONTACT", pin, mode: "NO" });
export const newOutput = (): Output => ({ id: uid(), type: "COIL", pin: "Q0" });
export const newRung = (): Rung => ({ id: uid(), logic: newContact(), outputs: [newOutput()] });

// ---------------- árvore lógica ----------------
// Achata AND dentro de AND / OR dentro de OR e remove grupos de um único filho
export function normalize(n: LogicNode): LogicNode {
  if (n.type !== "OP") return n;
  const nodes = n.nodes.flatMap((c) => {
    const m = normalize(c);
    return m.type === "OP" && m.op === n.op ? m.nodes : [m];
  });
  return nodes.length === 1 ? nodes[0] : { ...n, nodes };
}

export function findNode(n: LogicNode, id: string): LogicNode | null {
  if (n.id === id) return n;
  if (n.type === "OP") for (const c of n.nodes) { const f = findNode(c, id); if (f) return f; }
  return null;
}

export function updateNode(n: LogicNode, id: string, fn: (x: LogicNode) => LogicNode): LogicNode {
  if (n.id === id) return fn(n);
  if (n.type === "OP") return { ...n, nodes: n.nodes.map((c) => updateNode(c, id, fn)) };
  return n;
}

// Insere `fresh` ao lado de `targetId`: em série (AND) ou em paralelo (OR)
export function addNear(n: LogicNode, targetId: string, op: "AND" | "OR", fresh: LogicNode, before = false): LogicNode {
  if (n.id === targetId) return { id: uid(), type: "OP", op, nodes: before ? [fresh, n] : [n, fresh] };
  if (n.type !== "OP") return n;
  const idx = n.nodes.findIndex((c) => c.id === targetId);
  if (idx >= 0 && n.op === op) {
    const nodes = [...n.nodes];
    nodes.splice(before ? idx : idx + 1, 0, fresh);
    return { ...n, nodes };
  }
  return { ...n, nodes: n.nodes.map((c) => addNear(c, targetId, op, fresh, before)) };
}

export function removeNode(n: LogicNode, id: string): LogicNode | null {
  if (n.id === id) return null;
  if (n.type !== "OP") return n;
  const nodes = n.nodes.map((c) => removeNode(c, id)).filter((c): c is LogicNode => c !== null);
  if (nodes.length === 0) return null;
  return nodes.length === 1 ? nodes[0] : { ...n, nodes };
}

// Troca o tipo do elemento mantendo o id (e a seleção)
export function convertNode(n: LogicNode, type: "CONTACT" | "R_TRIG" | "F_TRIG" | "COMPARE"): LogicNode {
  if (n.type === type || n.type === "OP") return n;
  const pin = n.type === "COMPARE" ? "I0" : n.pin;
  if (type === "CONTACT") return { id: n.id, type, pin, mode: "NO" };
  if (type === "COMPARE") return { id: n.id, type, left: "A0", op: ">", right: "2000" };
  return { id: n.id, type, pin };
}

// ---------------- cópias (ids novos, para copiar/colar e duplicar) ----------------
export function cloneNode(n: LogicNode): LogicNode {
  return n.type === "OP" ? { ...n, id: uid(), nodes: n.nodes.map(cloneNode) } : { ...n, id: uid() };
}
export const cloneOutput = (o: Output): Output => ({ ...o, id: uid() });
export const cloneRung = (r: Rung): Rung => ({
  ...r, id: uid(), logic: cloneNode(r.logic), outputs: r.outputs.map(cloneOutput),
});

// ---------------- programa ----------------
// Todas as operações preservam o resto do programa (ex.: `symbols`) com `...p`
const mapRung = (p: Program, rungId: string, fn: (r: Rung) => Rung): Program =>
  ({ ...p, lines: p.lines.map((r) => (r.id === rungId ? fn(r) : r)) });

export const addRung = (p: Program): Program => ({ ...p, lines: [...p.lines, newRung()] });

export const removeRung = (p: Program, rungId: string): Program =>
  ({ ...p, lines: p.lines.filter((r) => r.id !== rungId) });

export function moveRung(p: Program, rungId: string, dir: -1 | 1): Program {
  const i = p.lines.findIndex((r) => r.id === rungId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= p.lines.length) return p;
  const lines = [...p.lines];
  [lines[i], lines[j]] = [lines[j], lines[i]];
  return { ...p, lines };
}

export function duplicateRung(p: Program, rungId: string): [Program, string] {
  const i = p.lines.findIndex((r) => r.id === rungId);
  if (i < 0) return [p, rungId];
  const copy = cloneRung(p.lines[i]);
  const lines = [...p.lines];
  lines.splice(i + 1, 0, copy);
  return [{ ...p, lines }, copy.id];
}

export const setComment = (p: Program, rungId: string, text: string): Program =>
  mapRung(p, rungId, (r) => ({ ...r, comment: text }));

// Nome simbólico de uma tag base ("I0"). Vazio remove. O espaço nas pontas só é cortado ao sair do campo.
export function setSymbol(p: Program, tag: string, name: string): Program {
  const symbols = { ...(p.symbols ?? {}) };
  if (name === "") delete symbols[tag];
  else symbols[tag] = name.slice(0, MAX_SYMBOL_LEN);
  return { ...p, symbols };
}

export const editNode = (p: Program, rungId: string, nodeId: string, fn: (x: LogicNode) => LogicNode): Program =>
  mapRung(p, rungId, (r) => ({ ...r, logic: updateNode(r.logic, nodeId, fn) }));

export const addNode = (p: Program, rungId: string, nodeId: string, op: "AND" | "OR"): [Program, string] => {
  const fresh = newContact();
  return [mapRung(p, rungId, (r) => ({ ...r, logic: normalize(addNear(r.logic, nodeId, op, fresh)) })), fresh.id];
};

// Cola um elemento em série depois de `targetId`
export const insertNodeAfter = (p: Program, rungId: string, targetId: string, fresh: LogicNode): Program =>
  mapRung(p, rungId, (r) => ({ ...r, logic: normalize(addNear(r.logic, targetId, "AND", fresh)) }));

// Cola um elemento em série no fim da lógica da linha
export const appendNode = (p: Program, rungId: string, fresh: LogicNode): Program =>
  mapRung(p, rungId, (r) => ({ ...r, logic: normalize({ id: uid(), type: "OP", op: "AND", nodes: [r.logic, fresh] }) }));

export const deleteNode = (p: Program, rungId: string, nodeId: string): Program =>
  mapRung(p, rungId, (r) => ({ ...r, logic: removeNode(r.logic, nodeId) ?? newContact() }));

export const addOutput = (p: Program, rungId: string): [Program, string] => {
  const o = newOutput();
  return [mapRung(p, rungId, (r) => ({ ...r, outputs: [...r.outputs, o] })), o.id];
};

// Insere depois da saída `afterId` (ou no fim, se for null/inexistente)
export const insertOutputAfter = (p: Program, rungId: string, afterId: string | null, fresh: Output): Program =>
  mapRung(p, rungId, (r) => {
    const outputs = [...r.outputs];
    const i = afterId ? outputs.findIndex((o) => o.id === afterId) : -1;
    outputs.splice(i < 0 ? outputs.length : i + 1, 0, fresh);
    return { ...r, outputs };
  });

export const deleteOutput = (p: Program, rungId: string, outId: string): Program =>
  mapRung(p, rungId, (r) => ({ ...r, outputs: r.outputs.filter((o) => o.id !== outId) }));

export function moveOutput(p: Program, rungId: string, outId: string, dir: -1 | 1): Program {
  return mapRung(p, rungId, (r) => {
    const i = r.outputs.findIndex((o) => o.id === outId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= r.outputs.length) return r;
    const outputs = [...r.outputs];
    [outputs[i], outputs[j]] = [outputs[j], outputs[i]];
    return { ...r, outputs };
  });
}

export function editOutput(p: Program, rungId: string, outId: string, patch: Partial<Output>): Program {
  return mapRung(p, rungId, (r) => ({
    ...r,
    outputs: r.outputs.map((o) => {
      if (o.id !== outId) return o;
      let next = { ...o, ...patch };
      if (patch.type) {   // ao trocar o tipo, ajusta pino e parâmetros para algo válido (e descarta os do tipo anterior)
        const t = next.type as OutputType;
        const pins = pinsForOutput(t);
        if (!pins.includes(next.pin)) next.pin = pins[0];
        if (needsPreset(t)) next = { id: next.id, type: t, pin: next.pin, preset: next.preset ?? (t === "CTU" ? 5 : 3000) };
        else if (t === "PWM") next = { id: next.id, type: t, pin: next.pin, freq: next.freq ?? 1000, duty: next.duty ?? "500" };
        else next = { id: next.id, type: t, pin: next.pin };
      }
      return next;
    }),
  }));
}

// ---------------- seleção ----------------
// Depois de desfazer/refazer a seleção pode apontar para algo que não existe mais
export function isSelectionValid(p: Program, sel: Selection): boolean {
  if (!sel) return false;
  const rung = p.lines.find((r) => r.id === sel.rungId);
  if (!rung) return false;
  if (sel.kind === "output") return rung.outputs.some((o) => o.id === sel.id);
  const n = findNode(rung.logic, sel.id);
  return !!n && n.type !== "OP";
}

// ---------------- arrastar e soltar ----------------
// before/after = em série antes/depois do alvo | above/below = em paralelo acima/abaixo
export type DropZone = "before" | "after" | "above" | "below";
export interface DropHint { rungId: string; nodeId: string; zone: DropZone }
// Saídas: soltar na metade de cima/de baixo de outra saída (da mesma linha ou de outra)
export interface OutHint { rungId: string; outId: string; after: boolean }

export function collectIds(n: LogicNode): string[] {
  return n.type === "OP" ? [n.id, ...n.nodes.flatMap(collectIds)] : [n.id];
}

export function describeNode(n: LogicNode): string {
  switch (n.type) {
    case "CONTACT": return n.mode === "NC" ? `${n.pin} (NC)` : n.pin;
    case "R_TRIG": return `${n.pin} ↑`;
    case "F_TRIG": return `${n.pin} ↓`;
    case "COMPARE": return `${n.left} ${n.op} ${n.right}`;
    case "OP": return n.op === "AND" ? "bloco em série" : "bloco em paralelo";
  }
}

// Move um elemento (ou grupo) para perto de `to.nodeId`, na mesma linha ou em outra.
// Ex.: OR[AND[I1,I0], I2] + soltar I2 "em paralelo" com I1  ->  AND[OR[I1,I2], I0]
export function moveNode(
  p: Program,
  from: { rungId: string; nodeId: string },
  to: DropHint,
): Program {
  const src = p.lines.find((r) => r.id === from.rungId);
  const dst = p.lines.find((r) => r.id === to.rungId);
  if (!src || !dst) return p;
  const moving = findNode(src.logic, from.nodeId);
  if (!moving) return p;
  if (from.rungId === to.rungId && findNode(moving, to.nodeId)) return p;   // alvo dentro do próprio bloco

  const op = to.zone === "before" || to.zone === "after" ? "AND" : "OR";
  const before = to.zone === "before" || to.zone === "above";
  const srcRest = removeNode(src.logic, from.nodeId) ?? newContact();

  return {
    ...p,
    lines: p.lines.map((r) => {
      if (r.id === from.rungId && r.id === to.rungId) {
        return { ...r, logic: normalize(addNear(srcRest, to.nodeId, op, moving, before)) };
      }
      if (r.id === from.rungId) return { ...r, logic: normalize(srcRest) };
      if (r.id === to.rungId) return { ...r, logic: normalize(addNear(r.logic, to.nodeId, op, moving, before)) };
      return r;
    }),
  };
}

// Move uma saída para antes/depois de outra saída (mesma linha ou outra linha)
export function moveOutputTo(p: Program, from: { rungId: string; outId: string }, to: OutHint): Program {
  const src = p.lines.find((r) => r.id === from.rungId);
  const moving = src?.outputs.find((o) => o.id === from.outId);
  if (!moving || from.outId === to.outId) return p;
  if (!p.lines.some((r) => r.id === to.rungId && r.outputs.some((o) => o.id === to.outId))) return p;

  return {
    ...p,
    lines: p.lines.map((r) => {
      let cur = r;
      if (r.id === from.rungId) cur = { ...cur, outputs: cur.outputs.filter((o) => o.id !== from.outId) };
      if (r.id === to.rungId) {
        const i = cur.outputs.findIndex((o) => o.id === to.outId);
        const outputs = [...cur.outputs];
        outputs.splice(to.after ? i + 1 : i, 0, moving);
        cur = { ...cur, outputs };
      }
      return cur;
    }),
  };
}