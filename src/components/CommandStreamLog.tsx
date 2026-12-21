import { Terminal, Trash2 } from 'lucide-react';
import type { CommandLogEntry } from '../types/studio';

interface CommandStreamLogProps {
  entries: CommandLogEntry[];
  onClear: () => void;
}

export function CommandStreamLog({ entries, onClear }: CommandStreamLogProps) {
  return (
    <aside className="rack-panel log-panel" aria-label="Real-Time JSON Command Stream">
      <div className="rack-header">
        <h2 className="rack-title">
          <Terminal size={13} color="var(--cyan)" />
          <span>Helium JSON Command Stream</span>
        </h2>

        <button
          id="btn-clear-log"
          type="button"
          className="btn-tiny-tab"
          onClick={onClear}
          disabled={entries.length === 0}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          <Trash2 size={11} />
          <span>CLEAR</span>
        </button>
      </div>

      <div className="log-list" id="command-log-list">
        {entries.length === 0 ? (
          <div className="log-empty">
            <span>No commands dispatched yet.</span>
            <span>
              Speak or type a musical edit to inspect the live typed JSON actions returned by{' '}
              <code>gemini-helium</code>.
            </span>
          </div>
        ) : (
          entries.map((entry) => {
            const badgeClass =
              entry.status === 'error'
                ? 'is-error'
                : entry.status === 'applied'
                  ? 'is-applied'
                  : entry.status === 'queued'
                    ? 'is-queued'
                    : 'is-pending';

            const badgeText =
              entry.status === 'pending_api'
                ? 'STREAMING'
                : entry.status === 'queued'
                  ? `QUEUED -> BAR ${entry.targetBar ?? '?'}`
                  : entry.status === 'applied'
                    ? entry.appliedBar
                      ? `APPLIED @ BAR ${entry.appliedBar}`
                      : 'APPLIED'
                    : entry.errorCode || 'ERROR';

            return (
              <div
                key={entry.id}
                className={`log-entry ${
                  entry.status === 'error'
                    ? 'is-error'
                    : entry.status === 'queued'
                      ? 'is-queued'
                      : ''
                }`}
              >
                <div className="log-entry-head">
                  <div className="log-meta-left">
                    <span>{entry.timestamp}</span>
                    <span>•</span>
                    <span>{entry.inputMode.toUpperCase()}</span>
                    {typeof entry.latencyMs === 'number' && (
                      <>
                        <span>•</span>
                        <span>{entry.latencyMs}ms</span>
                      </>
                    )}
                  </div>
                  <span className={`log-badge ${badgeClass}`}>{badgeText}</span>
                </div>

                <div className="log-entry-body">
                  <div className="log-prompt">"{entry.input}"</div>

                  {entry.summary && <div className="log-summary">{entry.summary}</div>}

                  {entry.status === 'error' && entry.errorMessage && (
                    <div className="log-error-box" role="alert">
                      <strong>{entry.errorCode || 'ERROR'}:</strong> {entry.errorMessage}
                    </div>
                  )}

                  {entry.actions && entry.actions.length > 0 && (
                    <pre className="log-json">
                      {JSON.stringify(
                        {
                          model: entry.model,
                          actions: entry.actions,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
