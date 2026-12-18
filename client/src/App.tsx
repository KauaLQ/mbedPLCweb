import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Header } from "./components/Header";
import { Inspector } from "./components/Inspector";
import { IOPanel } from "./components/IOPanel";
import { JsonDialog } from "./components/JsonDialog";
import { LinkPanel, type Sync } from "./components/LinkPanel";
import { MonitorPanel } from "./components/MonitorPanel";
import { RungView } from "./components/RungView";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { SymbolsPanel } from "./components/SymbolsPanel";
import { copySelection, pasteClip, type Clip } from "./editor/clipboard";
import { defaultProgram } from "./editor/defaultProgram";
import { ELEM_W, measure } from "./editor/layout";
import { lintProgram } from "./editor/lint";
import { exportProgram } from "./editor/serialize";
import { loadProgram, saveProgram } from "./editor/storage";
import {
  addNode, addOutput, addRung, collectIds, deleteNode, deleteOutput, describeNode, duplicateRung, findNode,
  isSelectionValid, moveNode, moveOutput, moveOutputTo, moveRung, removeRung, setComment,
  type DropHint, type DropZone, type OutHint, type Selection,
} from "./editor/tree";
import { useHardware } from "./hooks/useHardware";
import { useHistory } from "./hooks/useHistory";
import { useKeydown } from "./hooks/useKeydown";
import { usePlc } from "./hooks/usePlc";
import type { Program } from "./engine/types";
import {
  createTransports, initialTransportKind, saveTransportKind, transportSupported, type TransportKind,
} from "./transport";

type Theme = "light" | "dark";
type DragKind = "node" | "output";
const NO_IDS = new Set<string>();
const ZONE_TEXT: Record<DropZone, string> = {
  before: "em série, antes de",
  after: "em série, depois de",
  above: "em paralelo com",
  below: "em paralelo com",
};

function initialTheme(): Theme {
  try {
    const t = localStorage.getItem("mbedplc.theme");
    if (t === "light" || t === "dark") return t;
  } catch { /* ignora */ }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

// Descobre qual elemento está sob o ponteiro e em qual região dele (esquerda/direita = série, cima/baixo = paralelo)
function hitTest(x: number, y: number, fromRungId: string, dragId: string, program: Program): DropHint | null {
  const el = document.elementFromPoint(x, y)?.closest("[data-drop]");
  if (!el) return null;
  const rungId = el.getAttribute("data-rung")!;
  const nodeId = el.getAttribute("data-node")!;

  const src = program.lines.find((r) => r.id === fromRungId);
  const moving = src && findNode(src.logic, dragId);
  if (!moving) return null;
  if (rungId === fromRungId && findNode(moving, nodeId)) return null;   // não dá para soltar dentro de si mesmo

  const r = el.getBoundingClientRect();
  const fx = (x - r.left) / r.width;
  const fy = (y - r.top) / r.height;
  const zone: DropZone = fx < 0.28 ? "before" : fx > 0.72 ? "after" : fy < 0.5 ? "above" : "below";
  return { rungId, nodeId, zone };
}

// Saídas: metade de cima = antes, metade de baixo = depois da saída sob o ponteiro
function hitOutput(x: number, y: number, dragId: string): OutHint | null {
  const el = document.elementFromPoint(x, y)?.closest("[data-out-drop]");
  if (!el) return null;
  const outId = el.getAttribute("data-output")!;
  if (outId === dragId) return null;
  const r = el.getBoundingClientRect();
  return { rungId: el.getAttribute("data-rung")!, outId, after: (y - r.top) / r.height >= 0.5 };
}

export default function App() {
  // Programa com desfazer/refazer. `setProgram(valor | função, chave?)`: a chave agrupa edições seguidas (digitação)
  const history = useHistory<Program>(() => loadProgram() ?? defaultProgram());
  const program = history.value;
  const setProgram = history.set;

  const [selRaw, setSelRaw] = useState<Selection>(null);
  const sel = isSelectionValid(program, selRaw) ? selRaw : null;     // desfazer pode apagar o que estava selecionado
  const [clip, setClip] = useState<Clip | null>(null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [drag, setDrag] = useState<{ kind: DragKind; rungId: string; id: string; x: number; y: number } | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);
  const [outHint, setOutHint] = useState<OutHint | null>(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  // Meios de comunicação com o PLC real (USB e BLE); só dá para trocar com a conexão fechada
  const [transports] = useState(createTransports);
  const [kind, setKind] = useState<TransportKind>(initialTransportKind);
  const link = useHardware(transports[kind]);
  const online = link.status !== "offline";

  const { snap, running, run, stop, setInput, setAnalog } = usePlc(program, online, link.hw, link.analog, link.pwm);

  // JSON que o firmware receberia agora (já validado) e comparação com o último programa confirmado pelo ESP32
  const exported = useMemo(() => exportProgram(program), [program]);
  const sync: Sync = link.deployed === null ? "unknown" : exported.ok && exported.json === link.deployed ? "synced" : "dirty";
  const warnings = useMemo(() => lintProgram(program), [program]);

  const programRef = useRef(program);
  useEffect(() => { programRef.current = program; });

  useEffect(() => saveProgram(program), [program]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("mbedplc.theme", theme); } catch { /* ignora */ }
  }, [theme]);

  // Alinha as saídas de todas as linhas na mesma coluna
  const maxLogicW = useMemo(
    () => Math.max(ELEM_W, ...program.lines.map((r) => measure(r.logic).w)),
    [program],
  );

  // ---------------- ações do editor (botões e atalhos usam as mesmas) ----------------
  const say = (text: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = window.setTimeout(() => setToast(null), 1400);
  };
  const upload = () => { if (exported.ok) void link.upload(exported.json); };
  const doRun = () => (online ? void link.run() : run());
  const doStop = () => (online ? void link.stop() : stop());

  const doUndo = () => { if (history.canUndo) { history.undo(); say("Desfeito"); } };
  const doRedo = () => { if (history.canRedo) { history.redo(); say("Refeito"); } };

  const doDelete = () => {
    if (!sel) return;
    setProgram(sel.kind === "node" ? deleteNode(program, sel.rungId, sel.id) : deleteOutput(program, sel.rungId, sel.id));
    setSelRaw(null);
  };
  const doCopy = () => {
    const c = copySelection(program, sel);
    if (!c) return say("Nada selecionado");
    setClip(c);
    say("Copiado");
  };
  const doCut = () => {
    const c = copySelection(program, sel);
    if (!c) return say("Nada selecionado");
    setClip(c);
    doDelete();
    say("Recortado");
  };
  const pasteWith = (c: Clip | null, done: string) => {
    if (!c) return say("Área de transferência vazia");
    const r = pasteClip(program, sel, c);
    if (!r) return say("Selecione um elemento: o colado entra depois dele");
    setProgram(r[0]);
    setSelRaw(r[1]);
    say(done);
  };
  const doPaste = () => pasteWith(clip, "Colado");
  const doDuplicate = () => pasteWith(copySelection(program, sel), "Duplicado");

  const doAddNode = (op: "AND" | "OR") => {
    if (!sel || sel.kind !== "node") return say("Selecione um contato");
    const [p, id] = addNode(program, sel.rungId, sel.id, op);
    setProgram(p);
    setSelRaw({ rungId: sel.rungId, kind: "node", id });
  };
  const doAddOutput = () => {
    if (!sel) return say("Selecione um elemento da linha");
    const [p, id] = addOutput(program, sel.rungId);
    setProgram(p);
    setSelRaw({ rungId: sel.rungId, kind: "output", id });
  };
  const doMove = (dir: -1 | 1) => {
    if (!sel) return;
    setProgram(sel.kind === "output" ? moveOutput(program, sel.rungId, sel.id, dir) : moveRung(program, sel.rungId, dir));
  };

  // ---------------- atalhos de teclado ----------------
  useKeydown((e) => {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const selectedText = !!window.getSelection()?.toString();

    if (mod && k === "z") { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); }
    else if (mod && k === "y") { e.preventDefault(); doRedo(); }
    else if (mod && k === "c" && !selectedText) { e.preventDefault(); doCopy(); }
    else if (mod && k === "x" && !selectedText) { e.preventDefault(); doCut(); }
    else if (mod && k === "v") { e.preventDefault(); doPaste(); }
    else if (mod && k === "d") { e.preventDefault(); doDuplicate(); }
    else if (mod && k === "j") { e.preventDefault(); setJsonOpen(true); }
    else if (mod && e.key === "Enter") { e.preventDefault(); upload(); }
    else if (e.key === "Delete" || e.key === "Backspace") { if (sel) { e.preventDefault(); doDelete(); } }
    else if (e.key === "Escape") setSelRaw(null);
    else if (e.altKey && e.key === "ArrowUp") { e.preventDefault(); doMove(-1); }
    else if (e.altKey && e.key === "ArrowDown") { e.preventDefault(); doMove(1); }
    else if (!mod && !e.altKey && k === "s") doAddNode("AND");
    else if (!mod && !e.altKey && k === "p") doAddNode("OR");
    else if (!mod && !e.altKey && k === "o") doAddOutput();
    else if (!mod && !e.altKey && k === "n") setProgram((p) => addRung(p));
    else if (e.key === "?") setHelpOpen(true);
  }, !jsonOpen && !helpOpen);

  // ---------------- arrastar e soltar (elementos de lógica e saídas) ----------------
  const beginDrag = (dragKind: DragKind, rungId: string, id: string, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let active = false;     // só vira arraste depois de mover alguns pixels (clique continua selecionando)

    const probe = (x: number, y: number) => ({
      node: dragKind === "node" ? hitTest(x, y, rungId, id, programRef.current) : null,
      out: dragKind === "output" ? hitOutput(x, y, id) : null,
    });
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cleanup);
      document.body.classList.remove("dragging");
      setDrag(null);
      setHint(null);
      setOutHint(null);
    };
    const move = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        active = true;
        document.body.classList.add("dragging");
      }
      setDrag({ kind: dragKind, rungId, id, x: ev.clientX, y: ev.clientY });
      const t = probe(ev.clientX, ev.clientY);
      setHint(t.node);
      setOutHint(t.out);
    };
    const up = (ev: PointerEvent) => {
      const t = active ? probe(ev.clientX, ev.clientY) : { node: null, out: null };
      cleanup();
      const nodeTarget = t.node;
      const outTarget = t.out;
      if (nodeTarget) {
        const src = programRef.current.lines.find((r) => r.id === rungId);
        const moved = src && findNode(src.logic, id);
        setProgram((p) => moveNode(p, { rungId, nodeId: id }, nodeTarget));
        setSelRaw(moved && moved.type !== "OP" ? { rungId: nodeTarget.rungId, kind: "node", id } : null);
      } else if (outTarget) {
        setProgram((p) => moveOutputTo(p, { rungId, outId: id }, outTarget));
        setSelRaw({ rungId: outTarget.rungId, kind: "output", id });
      }
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cleanup);
  };

  // Dados do "fantasma" que acompanha o cursor
  let dragIds = NO_IDS;
  let ghost: { x: number; y: number; label: string; text: string } | null = null;
  if (drag) {
    const rung = program.lines.find((r) => r.id === drag.rungId);
    if (drag.kind === "node") {
      const node = rung && findNode(rung.logic, drag.id);
      if (node) {
        dragIds = new Set(collectIds(node));
        const targetRung = hint && program.lines.find((r) => r.id === hint.rungId);
        const target = targetRung && hint && findNode(targetRung.logic, hint.nodeId);
        ghost = {
          x: drag.x,
          y: drag.y,
          label: describeNode(node),
          text: hint && target ? `${ZONE_TEXT[hint.zone]} ${describeNode(target)}` : "solte sobre um elemento",
        };
      }
    } else {
      const out = rung?.outputs.find((o) => o.id === drag.id);
      if (out) {
        dragIds = new Set([out.id]);
        const target = outHint && program.lines.find((r) => r.id === outHint.rungId)?.outputs.find((o) => o.id === outHint.outId);
        ghost = {
          x: drag.x,
          y: drag.y,
          label: `${out.type} ${out.pin}`,
          text: outHint && target ? `${outHint.after ? "depois de" : "antes de"} ${target.type} ${target.pin}` : "solte sobre uma saída",
        };
      }
    }
  }

  return (
    <div className="app">
      <Header
        running={running}
        online={online}
        hwMode={link.hw?.mode ?? null}
        theme={theme}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        onRun={doRun}
        onStop={doStop}
        onUndo={doUndo}
        onRedo={doRedo}
        onExample={() => { setProgram(defaultProgram()); setSelRaw(null); }}
        onClear={() => { setProgram((p) => ({ ...p, lines: [] })); setSelRaw(null); }}
        onShowJson={() => setJsonOpen(true)}
        onHelp={() => setHelpOpen(true)}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
      />

      <main className="layout">
        <aside className="side">
          <LinkPanel
            kind={kind}
            supported={transportSupported(kind)}
            status={link.status}
            hasState={link.hw !== null}
            sync={sync}
            autorun={link.autorun}
            uploading={link.uploading}
            programError={exported.ok ? null : exported.error}
            error={link.error}
            notice={link.notice}
            log={link.log}
            onKind={(k) => { setKind(k); saveTransportKind(k); }}
            onConnect={() => void link.connect()}
            onDisconnect={() => void link.disconnect()}
            onUpload={upload}
            onAutorun={(v) => void link.changeAutorun(v)}
            onClearLog={link.clearLog}
          />
          <IOPanel snap={snap} symbols={program.symbols} online={online} setInput={setInput} setAnalog={setAnalog} />
          <MonitorPanel snap={snap} />
        </aside>

        <section className="canvas">
          {program.lines.length === 0 && <p className="hint empty">Nenhuma linha. Use “+ Nova linha” (ou a tecla N) para começar.</p>}

          {program.lines.map((rung, i) => (
            <RungView
              key={rung.id}
              rung={rung}
              index={i}
              total={program.lines.length}
              snap={snap}
              symbols={program.symbols}
              warnings={warnings.get(rung.id) ?? []}
              selectedId={sel && sel.rungId === rung.id ? sel.id : null}
              maxLogicW={maxLogicW}
              dragIds={dragIds}
              hint={hint && hint.rungId === rung.id ? hint : null}
              outHint={outHint && outHint.rungId === rung.id ? outHint : null}
              onDragStart={(id, e) => beginDrag("node", rung.id, id, e)}
              onOutputDragStart={(id, e) => beginDrag("output", rung.id, id, e)}
              onSelectNode={(id) => setSelRaw({ rungId: rung.id, kind: "node", id })}
              onSelectOutput={(id) => setSelRaw({ rungId: rung.id, kind: "output", id })}
              onMove={(dir) => setProgram((p) => moveRung(p, rung.id, dir))}
              onRemove={() => { setProgram((p) => removeRung(p, rung.id)); setSelRaw(null); }}
              onDuplicate={() => {
                const [p, id] = duplicateRung(program, rung.id);
                setProgram(p);
                say(`Linha duplicada (${p.lines.findIndex((r) => r.id === id) + 1})`);
              }}
              onAddOutput={() => {
                const [p, id] = addOutput(program, rung.id);
                setProgram(p);
                setSelRaw({ rungId: rung.id, kind: "output", id });
              }}
              onComment={(text) => setProgram(setComment(program, rung.id, text), `comment:${rung.id}`)}
            />
          ))}

          <button className="add-rung" onClick={() => setProgram((p) => addRung(p))}>+ Nova linha</button>
        </section>

        <aside className="side">
          <Inspector program={program} sel={sel} onProgram={setProgram} onSelect={setSelRaw} />
          <SymbolsPanel program={program} onProgram={setProgram} />
        </aside>
      </main>

      {ghost && (
        <div className="drag-ghost" style={{ left: ghost.x + 14, top: ghost.y + 14 }}>
          <b className="mono">{ghost.label}</b>
          <span>{ghost.text}</span>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}

      {jsonOpen && (
        <JsonDialog
          program={program}
          onImport={(p) => { setProgram(p); setSelRaw(null); }}
          onClose={() => setJsonOpen(false)}
        />
      )}
      {helpOpen && <ShortcutsDialog onClose={() => setHelpOpen(false)} />}
    </div>
  );
}