import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, UploadCloud } from 'lucide-react';
import { Dialog } from '../common/Dialog';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import { api } from '../../services/api';
import type { UserProfile } from '../../types';
import { easternDate } from '../../utils/easternTime';
import {
  PERSONAL_FIELD_LABELS, cleanRow, decodeCsv, parseCsv, planChanges, readPersonalRows, suggestMatches,
  type CleanRow, type FillMode, type PersonalField,
} from '../../utils/personalDetailsImport';

type Choice = { employeeId: string | null; needsConfirm: boolean; confirmed: boolean };
type Row = CleanRow & Choice;
const BATCH = 50;
const displayName = (name: string) => (/^[^a-z]+$/.test(name) ? name.toLowerCase().replace(/(^|[\s.-])([a-z])/g, (_, a, b) => a + b.toUpperCase()) : name);

/** HR uploads the personal-details spreadsheet; each row is matched to an employee, previewed, then saved. */
export function PersonalDetailsImport({ onClose, onComplete }: { onClose: () => void; onComplete: () => void }) {
  const [directory, setDirectory] = useState<UserProfile[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [fileName, setFileName] = useState('');
  const [mode, setMode] = useState<FillMode>('empty');
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [saved, setSaved] = useState<number | null>(null);
  const inFlight = useRef(false);
  const canClose = useUnsavedChanges(rows.length > 0 && saved === null, busy);

  const byId = useMemo(() => new Map(directory.map(e => [e.id, e])), [directory]);
  const sortedPeople = useMemo(() => [...directory].filter(e => e.status !== 'disabled').sort((a, b) => a.full_name.localeCompare(b.full_name)), [directory]);
  const view = useMemo(() => {
    const chosen = new Map<string, number>();
    rows.forEach(r => { if (r.employeeId) chosen.set(r.employeeId, (chosen.get(r.employeeId) || 0) + 1); });
    return rows.map((row, index) => {
      const employee = row.employeeId ? byId.get(row.employeeId) : undefined;
      const plan = employee ? planChanges(employee, row.values, mode) : { changes: [], kept: [] };
      const twice = Boolean(row.employeeId && chosen.get(row.employeeId)! > 1);
      const status: 'ready' | 'confirm' | 'none' | 'twice' | 'nothing' =
        !employee ? 'none' : twice ? 'twice' : row.needsConfirm && !row.confirmed ? 'confirm' : plan.changes.length ? 'ready' : 'nothing';
      return { row, index, employee, plan, status };
    });
  }, [rows, byId, mode]);
  const ready = view.filter(v => v.status === 'ready');
  const attention = view.filter(v => v.status === 'confirm' || v.status === 'twice' || v.status === 'none' || v.row.warnings.length);
  const shown = onlyAttention ? attention : view;
  const count = (s: string) => view.filter(v => v.status === s).length;

  async function load(file?: File) {
    if (!file) return;
    setError(''); setRows([]); setFileName(''); setSaved(null); setProgress('');
    if (!/\.(csv|xlsx)$/i.test(file.name) || file.size > 5 * 1024 * 1024) { setError('Choose a .csv or .xlsx file smaller than 5 MB.'); return; }
    setBusy(true);
    try {
      let grid: unknown[][];
      if (/\.xlsx$/i.test(file.name)) { const { readSheet } = await import('read-excel-file/browser'); grid = await readSheet(file, 1); }
      else grid = parseCsv(decodeCsv(new Uint8Array(await file.arrayBuffer())));
      const people = await api.getAllEmployees();
      const domains = [...new Set(people.map(p => (p.email || '').split('@')[1]?.toLowerCase()).filter(Boolean))] as string[];
      const today = easternDate();
      const cleaned = readPersonalRows(grid).map(source => cleanRow(source, today, domains));
      if (!cleaned.length) throw new Error('No employees were found in this file.');
      const suggestions = suggestMatches(cleaned.map(c => ({ name: c.source.name })), people);
      setDirectory(people);
      setRows(cleaned.map((c, i) => ({ ...c, employeeId: suggestions[i].employeeId, needsConfirm: suggestions[i].state !== 'matched', confirmed: false })));
      setFileName(file.name);
    } catch (e) { setError((e as Error).message || 'This file could not be read.'); }
    finally { setBusy(false); }
  }
  const choose = (index: number, employeeId: string | null) => setRows(all => all.map((r, i) => i === index ? { ...r, employeeId, needsConfirm: false, confirmed: true } : r));
  const confirm = (index: number, confirmed: boolean) => setRows(all => all.map((r, i) => i === index ? { ...r, confirmed } : r));

  async function save() {
    if (inFlight.current || !ready.length) return;
    inFlight.current = true; setBusy(true); setError('');
    let done = 0;
    try {
      // Plan again from the latest records, so nothing typed in HR Hub meanwhile is overwritten by surprise.
      const fresh = new Map((await api.getAllEmployees()).map(e => [e.id, e]));
      const updates = ready.map(v => {
        const current = fresh.get(v.employee!.id);
        if (!current) throw new Error(`${v.employee!.full_name} is no longer in HR Hub. Reload the file.`);
        const { changes } = planChanges(current, v.row.values, mode);
        return { employee_id: current.id, fields: Object.fromEntries(changes.map(c => [c.field, c.to])) };
      }).filter(u => Object.keys(u.fields).length);
      for (let i = 0; i < updates.length; i += BATCH) {
        setProgress(`Saving ${i + 1}–${Math.min(i + BATCH, updates.length)} of ${updates.length} employees…`);
        done += (await api.importPersonalDetails(updates.slice(i, i + BATCH))).updated;
      }
      setSaved(done); setProgress(''); onComplete();
    } catch (e) {
      setError(`${(e as Error).message}${done ? ` ${done} employees were already saved; import the file again to finish the rest.` : ' Nothing was saved.'}`);
      setProgress(''); onComplete();
    } finally { setBusy(false); inFlight.current = false; }
  }

  return (
    <Dialog title="Import personal details" busy={busy} onClose={() => { if (canClose()) onClose(); }} className="go-pdi max-w-6xl w-[96vw]">
      <div className="go-pdi-body">
        {saved !== null ? (
          <div className="go-pdi-done" role="status">
            <CheckCircle2 size={40} aria-hidden="true" />
            <h3>Saved personal details for {saved} {saved === 1 ? 'employee' : 'employees'}</h3>
            <p>Each change is in the Activity Log. Rows you skipped or that needed fixing were not changed; correct them in the file and import it again, or edit those employees directly.</p>
            <button type="button" className="go-button go-button-primary" onClick={onClose}>Done</button>
          </div>
        ) : !rows.length ? (
          <>
            <p className="go-pdi-intro">Upload the spreadsheet with your employees' personal details. HR Hub reads each row, suggests which employee it belongs to and shows what will be added. Nothing is saved until you click <strong>Save</strong>.</p>
            <label className="go-pdi-drop">
              <UploadCloud size={30} aria-hidden="true" />
              <strong>{busy ? 'Reading the file…' : 'Choose a .csv or .xlsx file'}</strong>
              <span>Columns: Name, Date of Birth, Email Address, Mobile Number, Mobile Number 2, Emergency Contact Person, Emergency Contact Number, Relationship, Address. Other columns are ignored.</span>
              <input type="file" accept=".csv,.xlsx" disabled={busy} onChange={e => { void load(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <p className="go-pdi-tip"><FileSpreadsheet size={16} aria-hidden="true" />If phone numbers in your CSV look like <code>6.39E+11</code>, Excel has cut their digits. Upload the original <strong>.xlsx</strong> file instead, which keeps every digit.</p>
          </>
        ) : (
          <>
            <div className="go-pdi-summary">
              <p><strong>{fileName}</strong> · {rows.length} people</p>
              <ul>
                <li className="is-ready">{count('ready')} ready</li>
                <li className="is-check">{count('confirm') + count('twice')} to confirm</li>
                <li>{count('none')} not matched</li>
                <li>{count('nothing')} nothing new</li>
                <li className="is-warn">{view.filter(v => v.row.warnings.length).length} with problems</li>
              </ul>
            </div>
            <fieldset className="go-pdi-mode">
              <legend>When HR Hub already has a value</legend>
              <label><input type="radio" name="pdi-mode" checked={mode === 'empty'} disabled={busy} onChange={() => setMode('empty')} />Keep what's in HR Hub; only fill empty fields</label>
              <label><input type="radio" name="pdi-mode" checked={mode === 'replace'} disabled={busy} onChange={() => setMode('replace')} />Replace it with the file</label>
            </fieldset>
            <label className="go-pdi-filter"><input type="checkbox" checked={onlyAttention} onChange={e => setOnlyAttention(e.target.checked)} />Show only rows that need attention ({attention.length})</label>
            <ul className="go-pdi-list" aria-label="People in the file">
              {shown.map(({ row, index, employee, plan, status }) => (
                <li key={index} className={`go-pdi-row is-${status}`}>
                  <div className="go-pdi-who">
                    <strong>{displayName(row.source.name)}</strong>
                    <small>Row {row.source.line} in the file</small>
                  </div>
                  <div className="go-pdi-match">
                    <select aria-label={`HR Hub employee for ${row.source.name}`} value={row.employeeId || ''} disabled={busy} onChange={e => choose(index, e.target.value || null)}>
                      <option value="">— Skip this row —</option>
                      {sortedPeople.map(p => <option key={p.id} value={p.id}>{p.full_name}{p.employee_id ? ` · ${p.employee_id}` : ''}</option>)}
                    </select>
                    {row.needsConfirm && row.employeeId && status !== 'twice' && <label className="go-pdi-confirm"><input type="checkbox" checked={row.confirmed} disabled={busy} onChange={e => confirm(index, e.target.checked)} />This is the right person</label>}
                    {status === 'twice' && <p className="go-pdi-note is-warn">This employee is chosen on another row too. Keep one.</p>}
                    {status === 'none' && <p className="go-pdi-note">No employee chosen. Pick one, or the row is skipped.</p>}
                  </div>
                  <div className="go-pdi-changes">
                    {employee && (plan.changes.length
                      ? <p><span className="go-pdi-tag">{status === 'ready' ? 'Will add' : 'Would add'}</span>{plan.changes.map(c => PERSONAL_FIELD_LABELS[c.field as PersonalField]).join(', ')}</p>
                      : <p className="go-pdi-muted">Nothing new for this employee.</p>)}
                    {plan.kept.length > 0 && <p className="go-pdi-muted">Keeps HR Hub's {plan.kept.map(c => PERSONAL_FIELD_LABELS[c.field as PersonalField].toLowerCase()).join(', ')} (the file has a different value).</p>}
                    {row.warnings.map((w, i) => <p key={i} className="go-pdi-note is-warn"><AlertTriangle size={14} aria-hidden="true" />{w}</p>)}
                    {employee && (plan.changes.length > 0 || plan.kept.length > 0) && (
                      <details>
                        <summary>See values</summary>
                        <dl>{[...plan.changes, ...plan.kept].map(c => <React.Fragment key={c.field}><dt>{PERSONAL_FIELD_LABELS[c.field as PersonalField]}</dt><dd><span>{c.from || 'empty'}</span> → <b>{plan.kept.includes(c) ? `${c.to} (not saved)` : c.to}</b></dd></React.Fragment>)}</dl>
                      </details>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <div className="go-pdi-footer">
              <p>{ready.length ? `${ready.length} ${ready.length === 1 ? 'employee' : 'employees'} will be updated.` : 'No rows are ready yet.'} Other rows are not changed.</p>
              <button type="button" className="go-button go-button-secondary" disabled={busy} onClick={() => { setRows([]); setFileName(''); }}>Choose another file</button>
              <button type="button" className="go-button go-button-primary" disabled={busy || !ready.length} onClick={() => void save()}>{busy ? 'Saving…' : `Save details for ${ready.length}`}</button>
            </div>
          </>
        )}
        {error && <p role="alert" className="go-pdi-error">{error}</p>}
        <p role="status" aria-live="polite" className="go-pdi-progress">{progress}</p>
      </div>
    </Dialog>
  );
}
