import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_PROGRAM_BYTES, exportProgram, importProgram } from "../editor/serialize";
import type { Program } from "../engine/types";

interface Props {
  program: Program;
  onImport: (p: Program) => void;
  onClose: () => void;
}

export function JsonDialog({ program, onImport, onClose }: Props) {
  const [tab, setTab] = useState<"export" | "import">("export");
  const [pretty, setPretty] = useState(true);
  const [meta, setMeta] = useState(false);          // inclui nomes das tags e comentários (arquivo de projeto)
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const out = useMemo(() => exportProgram(program, pretty, meta), [program, pretty, meta]);
  const imported = useMemo(() => (draft.trim() ? importProgram(draft) : null), [draft]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      area.current?.select();          // sem Clipboard API (contexto inseguro): usa o método antigo
      document.execCommand("copy");
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function loadFile(file: File | undefined) {
    if (file) setDraft(await file.text());
  }

  const bytes = out.ok ? out.bytes : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="JSON do programa" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="tabs">
            <button className={tab === "export" ? "active" : ""} onClick={() => setTab("export")}>Ver / copiar</button>
            <button className={tab === "import" ? "active" : ""} onClick={() => setTab("import")}>Importar</button>
          </div>
          <span className="spacer" />
          <button onClick={onClose}>Fechar</button>
        </div>

        {tab === "export" && (
          <>
            {out.ok ? (
              <textarea ref={area} className="json-area" readOnly value={out.json} spellCheck={false} />
            ) : (
              <p className="msg error">Este programa não pode ser enviado: {out.error}</p>
            )}
            <div className="actions">
              <span className={bytes > MAX_PROGRAM_BYTES * 0.9 ? "mono counter warn" : "mono counter"}>
                {bytes} / {MAX_PROGRAM_BYTES} bytes (o que vai ao ESP32)
              </span>
              <span className="spacer" />
              <label className="mono counter" title="Nomes das tags e comentários não vão para o ESP32; servem para salvar o projeto">
                <input type="checkbox" checked={meta} onChange={(e) => setMeta(e.target.checked)} /> Com nomes e comentários
              </label>
              <label className="mono counter">
                <input type="checkbox" checked={pretty} onChange={(e) => setPretty(e.target.checked)} /> Formatado
              </label>
              <button className="primary" disabled={!out.ok} onClick={() => out.ok && void copy(out.json)}>
                {copied ? "Copiado!" : "Copiar JSON"}
              </button>
            </div>
          </>
        )}

        {tab === "import" && (
          <>
            <textarea
              className="json-area"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder='Cole aqui o JSON do firmware, ex.: {"lines":[...]}'
              spellCheck={false}
            />
            {imported && !imported.ok && <p className="msg error">{imported.error}</p>}
            {imported && imported.ok && (
              <p className="msg ok">Válido: {imported.program.lines.length} linha(s), {imported.bytes} bytes.</p>
            )}
            <div className="actions">
              <label className="file-pick">
                <input type="file" accept=".json,application/json"
                  onChange={(e) => { void loadFile(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
              <span className="spacer" />
              <button
                className="primary"
                disabled={!imported || !imported.ok}
                title="Substitui o programa atual do editor"
                onClick={() => { if (imported && imported.ok) { onImport(imported.program); onClose(); } }}
              >
                Aplicar ao editor
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}