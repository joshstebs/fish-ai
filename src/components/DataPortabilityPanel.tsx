import React, { useRef, useState } from 'react';
import { Download, RotateCcw, ShieldAlert, Upload } from 'lucide-react';
import {
  createLocalFishingDataBackup,
  MAX_FISHING_BACKUP_BYTES,
  restoreFishingDataBackup,
  validateFishingDataBackup,
  type FishingDataBackup,
} from '../utils/dataBackup';

function downloadBackup() {
  const backup = createLocalFishingDataBackup();
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `FishAI_Fishing_Data_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DataPortabilityPanel() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [backup, setBackup] = useState<FishingDataBackup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    setBackup(null);
    setConfirmReplace(false);
    setError(null);
    if (!file) return;
    if (file.size > MAX_FISHING_BACKUP_BYTES) {
      setError('This file is larger than 15 MB. Choose a smaller FishAI backup.');
      return;
    }

    try {
      const parsed: unknown = JSON.parse(await file.text());
      const result = validateFishingDataBackup(parsed);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setBackup(result.backup);
    } catch {
      setError('FishAI could not read this file. Choose a valid JSON backup.');
    }
  };

  const handleRestore = () => {
    if (!backup) return;
    setBusy(true);
    setError(null);
    try {
      restoreFishingDataBackup(backup);
      window.location.reload();
    } catch (restoreError) {
      setError(restoreError instanceof Error ? restoreError.message : 'FishAI could not restore this backup.');
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="data-portability-heading" className="space-y-4 rounded-xl border border-white/10 bg-slate-900 p-5 shadow-xl">
      <div>
        <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400">
          <RotateCcw className="h-3.5 w-3.5 text-sky-400" /> Fishing data backup
        </span>
        <h3 id="data-portability-heading" className="mt-2 text-lg font-black text-white">Keep a copy of your fishing data</h3>
        <p className="mt-1 text-sm leading-relaxed text-slate-400">
          Save your catches, saved spots, tackle box and angler profile as a file. FishAI keeps this backup on your device; it does not sync it to an account or server.
        </p>
      </div>

      <div role="note" className="flex gap-2 rounded-lg border border-amber-500/25 bg-amber-950/30 p-3 text-xs leading-relaxed text-amber-100">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
        <p>The file can include exact fishing coordinates, catch notes and photos. Store it somewhere private. Restoring replaces this device's fishing data.</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => { setError(null); downloadBackup(); }}
          className="flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-950 transition-colors hover:bg-emerald-400"
        >
          <Download className="h-4 w-4" /> Download backup
        </button>
        <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-700 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-200 transition-colors hover:border-sky-400 hover:text-white focus-within:outline focus-within:outline-2 focus-within:outline-sky-400">
          <Upload className="h-4 w-4" /> Choose backup
          <input ref={inputRef} type="file" accept="application/json,.json" onChange={handleFile} className="sr-only" />
        </label>
      </div>

      {backup && (
        <div className="space-y-3 rounded-lg border border-sky-500/25 bg-sky-950/20 p-3">
          <p className="text-sm font-bold text-sky-100">Backup ready to restore</p>
          <p className="text-xs leading-relaxed text-slate-300">
            {backup.data.catches.length} catches · {backup.data.spots.length} spots · {backup.data.tackle.length} tackle items · profile included. Selecting Restore replaces these four local data groups and reloads the app.
          </p>
          {!confirmReplace ? (
            <button
              type="button"
              onClick={() => setConfirmReplace(true)}
              className="min-h-[44px] rounded-lg border border-amber-500/50 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-amber-100 hover:bg-amber-950/50"
            >
              Restore this backup
            </button>
          ) : (
            <div role="group" aria-label="Confirm replacement" className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleRestore}
                disabled={busy}
                className="min-h-[44px] rounded-lg bg-amber-400 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-slate-950 hover:bg-amber-300 disabled:opacity-60"
              >
                {busy ? 'Restoring…' : 'Confirm replace local data'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmReplace(false)}
                disabled={busy}
                className="min-h-[44px] rounded-lg px-4 py-2.5 text-xs font-bold text-slate-300 underline underline-offset-4"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    </section>
  );
}
