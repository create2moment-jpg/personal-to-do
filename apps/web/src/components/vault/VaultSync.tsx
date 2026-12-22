/** The place of "Sync with Git" (B-077) in the vault's settings. The server side is not connected yet. */
export function VaultSync() {
  return (
    <section className="vt-set" aria-labelledby="vt-sync">
      <h3 id="vt-sync">Sync with Git</h3>
      <div className="vt-rows">
        <div className="vt-setting">
          <div>
            <div>Off</div>
            <p className="vt-help">Not available yet. The vault works fully without it, and it is part of every backup.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
