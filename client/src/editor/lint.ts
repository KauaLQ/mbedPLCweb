import type { Program } from "../engine/types";

// Avisos que não impedem o envio, mas quase sempre são engano:
//  - o mesmo timer/contador/PWM instruído em mais de um lugar (as instruções brigam pelo mesmo estado);
//  - mais de uma bobina (COIL) na mesma saída/memória (vale a última linha do scan).
// Devolve rungId -> mensagens.
export function lintProgram(p: Program): Map<string, string[]> {
  const uses = new Map<string, { label: string; rungs: string[] }>();
  const add = (key: string, label: string, rungId: string) => {
    const u = uses.get(key) ?? { label, rungs: [] };
    u.rungs.push(rungId);
    uses.set(key, u);
  };

  for (const r of p.lines) {
    for (const o of r.outputs) {
      if (o.type === "TON" || o.type === "TOF") add(`T:${o.pin}`, `${o.pin} é usado por mais de um temporizador`, r.id);
      else if (o.type === "CTU") add(`C:${o.pin}`, `${o.pin} é usado por mais de um contador`, r.id);
      else if (o.type === "PWM") add(`P:${o.pin}`, `${o.pin} é usado por mais de uma instrução PWM`, r.id);
      else if (o.type === "COIL") add(`Q:${o.pin}`, `${o.pin} tem mais de uma bobina (COIL)`, r.id);
    }
  }

  const warnings = new Map<string, string[]>();
  for (const u of uses.values()) {
    if (u.rungs.length < 2) continue;
    for (const id of new Set(u.rungs)) warnings.set(id, [...(warnings.get(id) ?? []), u.label]);
  }
  return warnings;
}