import type { LogicNode, Output, Program } from "../engine/types";
import {
  appendNode, cloneNode, cloneOutput, findNode, insertNodeAfter, insertOutputAfter, type Selection,
} from "./tree";

// Área de transferência interna do editor (copiar/recortar/colar/duplicar)
export type Clip = { kind: "node"; node: LogicNode } | { kind: "output"; output: Output };

export function copySelection(p: Program, sel: Selection): Clip | null {
  if (!sel) return null;
  const rung = p.lines.find((r) => r.id === sel.rungId);
  if (!rung) return null;
  if (sel.kind === "node") {
    const n = findNode(rung.logic, sel.id);
    return n && n.type !== "OP" ? { kind: "node", node: n } : null;
  }
  const o = rung.outputs.find((x) => x.id === sel.id);
  return o ? { kind: "output", output: o } : null;
}

// Cola depois do elemento selecionado (ou no fim da linha, se o tipo selecionado for outro).
// Devolve o novo programa e a nova seleção (o item colado).
export function pasteClip(p: Program, sel: Selection, clip: Clip): [Program, Selection] | null {
  if (!sel) return null;
  if (clip.kind === "node") {
    const fresh = cloneNode(clip.node);
    const next = sel.kind === "node" ? insertNodeAfter(p, sel.rungId, sel.id, fresh) : appendNode(p, sel.rungId, fresh);
    return [next, { rungId: sel.rungId, kind: "node", id: fresh.id }];
  }
  const fresh = cloneOutput(clip.output);
  const next = insertOutputAfter(p, sel.rungId, sel.kind === "output" ? sel.id : null, fresh);
  return [next, { rungId: sel.rungId, kind: "output", id: fresh.id }];
}