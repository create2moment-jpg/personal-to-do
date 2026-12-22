import { Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { errorText } from "../../lib/errors";
import { vault } from "../../lib/vault";
import { Dialog } from "../primitives";

function Sheet({ file }: { file: string }) {
  const name = file.split("/").pop() ?? "vault.age";
  return (
    <>
      <h1>Recovery sheet for the password vault</h1>
      <p>Printed {new Date().toLocaleDateString(undefined, { dateStyle: "long" })}. Keep this paper somewhere safe, not with the computer. Whoever has it and the file can read everything in the vault.</p>
      <h2>Passphrase</h2>
      <p>Write it here by hand, with every hyphen and space:</p>
      <div className="line" />
      <div className="line" />
      <h2>The file</h2>
      <p>
        <code>{file}</code>
      </p>
      <p>It is also in every backup of Personal OS, in the folder “vault”.</p>
      <h2>Open it without this app</h2>
      <p>
        The file is in the open “age” format. Install the free program age (age-encryption.org) and run this in the folder of the file. It asks for the passphrase and shows the entries as text:
      </p>
      <p>
        <code>age -d {name}</code>
      </p>
      <h2>If the passphrase was changed</h2>
      <p>Print and write a new sheet. Older versions and backups still open with the passphrase they were saved with, so keep the old sheet as long as you keep them.</p>
    </>
  );
}

/** The app never prints the passphrase: it would pass through the print queue and maybe a file. */
export function RecoverySheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [file, setFile] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    setError("");
    vault.versions().then((v) => setFile(v.file), (e: unknown) => setError(errorText(e)));
  }, [open]);
  return (
    <>
      <Dialog open={open} onClose={onClose} label="Recovery sheet" width={680}>
        <div className="wg-dialog">
          <h3>Recovery sheet</h3>
          {error ? (
            <p className="vt-error" role="alert">
              {error}
            </p>
          ) : (
            <div className="vt-paper" data-testid="recovery-sheet">
              <Sheet file={file} />
            </div>
          )}
          <p className="vt-help">The passphrase is not printed: you write it by hand, so it never passes through a printer.</p>
          <div className="wg-dialog-foot">
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <button type="button" className="btn primary" disabled={!file} onClick={() => window.print()}>
              <Printer /> Print
            </button>
          </div>
        </div>
      </Dialog>
      {open && file && createPortal(<div className="vt-print"><Sheet file={file} /></div>, document.body)}
    </>
  );
}

/** "Check my sheet": does what is written on the paper open the file? */
export function CheckSheet({ open, onClose, Input }: { open: boolean; onClose: () => void; Input: typeof import("./fields").SecretInput }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"" | "busy" | "yes">("");
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setText("");
    setState("");
    setError("");
    if (open) window.setTimeout(() => field.current?.focus(), 50);
  }, [open]);
  return (
    <Dialog open={open} onClose={onClose} label="Check my sheet" width={480}>
      <form
        className="wg-dialog"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text || state === "busy") return;
          setState("busy");
          setError("");
          vault.check(text).then(
            () => {
              setState("yes");
              setText("");
            },
            (err: unknown) => {
              setState("");
              setError(errorText(err));
            },
          );
        }}
      >
        <h3>Check my sheet</h3>
        <label className="vt-field">
          Type the passphrase exactly as it is on the paper
          <Input ref={field} what="passphrase" value={text} onChange={(e) => setText(e.target.value)} readOnly={state === "busy"} />
        </label>
        {error && (
          <p className="vt-error" role="alert">
            {error}
          </p>
        )}
        {state === "yes" && (
          <p className="vt-note" role="status">
            <strong>Your sheet is right.</strong> This passphrase opens the vault file.
          </p>
        )}
        <div className="wg-dialog-foot">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn primary" disabled={!text || state === "busy"}>
            {state === "busy" ? "Checking…" : "Check"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
