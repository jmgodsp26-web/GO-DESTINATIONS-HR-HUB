import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FolderOpen, ImagePlus, Images } from 'lucide-react';
import { Dialog } from '../common/Dialog';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import { api } from '../../services/api';
import type { UserProfile } from '../../types';
import { MAX_PHOTOS_PER_IMPORT, PHOTO_BATCH, fileBase, suggestPhotoMatches } from '../../utils/photoImport';
import { isImportablePhoto, prepareImportPhoto } from '../../utils/profilePhoto';

type Mode = 'empty' | 'replace';
interface Row { fileName: string; photo: string; problem: string; employeeId: string | null; needsConfirm: boolean; confirmed: boolean }
const isPhotoFile = (file: File) => isImportablePhoto(file) || /\.(heic|heif)$/i.test(file.name);
const hasPhoto = (employee?: UserProfile) => Boolean(employee?.avatar_url?.trim());

/** HR chooses many photo files at once; each is matched to an employee by its file name, previewed, then saved. */
export function PhotoImport({ onClose, onComplete }: { onClose: () => void; onComplete: () => void }) {
  const [directory, setDirectory] = useState<UserProfile[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [ignored, setIgnored] = useState(0);
  const [mode, setMode] = useState<Mode>('empty');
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
    rows.forEach(r => { if (r.employeeId && !r.problem) chosen.set(r.employeeId, (chosen.get(r.employeeId) || 0) + 1); });
    return rows.map((row, index) => {
      const employee = row.employeeId ? byId.get(row.employeeId) : undefined;
      const status: 'problem' | 'none' | 'twice' | 'confirm' | 'kept' | 'ready' =
        row.problem ? 'problem' : !employee ? 'none' : chosen.get(employee.id)! > 1 ? 'twice'
          : row.needsConfirm && !row.confirmed ? 'confirm' : hasPhoto(employee) && mode === 'empty' ? 'kept' : 'ready';
      return { row, index, employee, status };
    });
  }, [rows, byId, mode]);
  const ready = view.filter(v => v.status === 'ready');
  const attention = view.filter(v => v.status !== 'ready' && v.status !== 'kept');
  const shown = onlyAttention ? attention : view;
  const count = (s: string) => view.filter(v => v.status === s).length;

  async function load(list: FileList | File[] | null) {
    const all = Array.from(list || []);
    if (!all.length) return;
    setError(''); setRows([]); setSaved(null); setProgress(''); setIgnored(0);
    const files = all.filter(isPhotoFile).sort((a, b) => a.name.localeCompare(b.name));
    if (!files.length) { setError('No photos were found. Choose JPG, PNG or WebP files.'); return; }
    if (files.length > MAX_PHOTOS_PER_IMPORT) { setError(`Choose up to ${MAX_PHOTOS_PER_IMPORT} photos at a time. You chose ${files.length}.`); return; }
    setBusy(true);
    try {
      const people = await api.getAllEmployees();
      const prepared: { fileName: string; photo: string; problem: string }[] = [];
      for (let i = 0; i < files.length; i++) {
        setProgress(`Preparing photo ${i + 1} of ${files.length}…`);
        try { prepared.push({ fileName: files[i].name, photo: await prepareImportPhoto(files[i]), problem: '' }); }
        catch (e) { prepared.push({ fileName: files[i].name, photo: '', problem: (e as Error).message }); }
      }
      const suggestions = suggestPhotoMatches(prepared.map(p => p.fileName), people);
      setDirectory(people);
      setIgnored(all.length - files.length);
      setRows(prepared.map((p, i) => ({ ...p, employeeId: suggestions[i].employeeId, needsConfirm: suggestions[i].state !== 'matched', confirmed: false })));
    } catch (e) { setError((e as Error).message || 'The photos could not be read.'); }
    finally { setBusy(false); setProgress(''); }
  }
  const choose = (index: number, employeeId: string | null) => setRows(all => all.map((r, i) => i === index ? { ...r, employeeId, needsConfirm: false, confirmed: true } : r));
  const confirm = (index: number, confirmed: boolean) => setRows(all => all.map((r, i) => i === index ? { ...r, confirmed } : r));

  async function save() {
    if (inFlight.current || !ready.length) return;
    inFlight.current = true; setBusy(true); setError('');
    let done = 0;
    try {
      // Check the latest records first, so a photo added in HR Hub meanwhile is not replaced by surprise.
      const fresh = new Map((await api.getAllEmployees()).map(e => [e.id, e]));
      const updates = ready.filter(v => {
        const current = fresh.get(v.employee!.id);
        if (!current) throw new Error(`${v.employee!.full_name} is no longer in HR Hub. Choose the photos again.`);
        return mode === 'replace' || !hasPhoto(current);
      }).map(v => ({ employee_id: v.employee!.id, avatar_url: v.row.photo }));
      for (let i = 0; i < updates.length; i += PHOTO_BATCH) {
        setProgress(`Saving ${i + 1}–${Math.min(i + PHOTO_BATCH, updates.length)} of ${updates.length} photos…`);
        done += (await api.importEmployeePhotos(updates.slice(i, i + PHOTO_BATCH))).updated;
      }
      setSaved(done); setProgress(''); onComplete();
    } catch (e) {
      setError(`${(e as Error).message}${done ? ` ${done} photos were already saved; choose the photos again to finish the rest.` : ' Nothing was saved.'}`);
      setProgress(''); onComplete();
    } finally { setBusy(false); inFlight.current = false; }
  }

  return (
    <Dialog title="Import photos" busy={busy} onClose={() => { if (canClose()) onClose(); }} className="go-pdi go-phi max-w-6xl w-[96vw]">
      <div className="go-pdi-body">
        {saved !== null ? (
          <div className="go-pdi-done" role="status">
            <CheckCircle2 size={40} aria-hidden="true" />
            <h3>Saved photos for {saved} {saved === 1 ? 'employee' : 'employees'}</h3>
            <p>Each photo is recorded in the Activity Log. Photos you skipped were not saved; you can import them again any time.</p>
            <button type="button" className="go-button go-button-primary" onClick={onClose}>Done</button>
          </div>
        ) : !rows.length ? (
          <>
            <p className="go-pdi-intro">Choose all your employee photos at once. HR Hub matches each photo to an employee by its <strong>file name</strong>, resizes it and shows you the result. Nothing is saved until you click <strong>Save</strong>.</p>
            <div className="go-pdi-drop go-phi-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) void load(e.dataTransfer.files); }}>
              <Images size={30} aria-hidden="true" />
              <strong>{busy ? progress || 'Reading the photos…' : 'Choose photos, or drop them here'}</strong>
              <span>JPG, PNG or WebP. Up to {MAX_PHOTOS_PER_IMPORT} photos at a time.</span>
              <div className="go-phi-pick">
                <label className={`go-button go-button-primary${busy ? ' is-disabled' : ''}`}><ImagePlus size={16} aria-hidden="true" />Choose photos
                  <input type="file" accept="image/jpeg,image/png,image/webp,.heic,.heif" multiple disabled={busy} onChange={e => { void load(e.target.files); e.target.value = ''; }} />
                </label>
                <label className={`go-button go-button-secondary${busy ? ' is-disabled' : ''}`}><FolderOpen size={16} aria-hidden="true" />Choose a folder
                  <input type="file" multiple disabled={busy} {...{ webkitdirectory: '', directory: '' }} onChange={e => { void load(e.target.files); e.target.value = ''; }} />
                </label>
              </div>
            </div>
            <p className="go-pdi-tip"><ImagePlus size={16} aria-hidden="true" /><span>Name each file after the employee: full name, employee ID or work email. For example <code>Maria Santos.jpg</code>, <code>HR-101.png</code> or <code>maria.santos@company.com.jpg</code>. Photos with other names can still be assigned by hand on the next screen.</span></p>
          </>
        ) : (
          <>
            <div className="go-pdi-summary">
              <p><strong>{rows.length} {rows.length === 1 ? 'photo' : 'photos'}</strong>{ignored > 0 && ` · ${ignored} other ${ignored === 1 ? 'file' : 'files'} ignored`}</p>
              <ul>
                <li className="is-ready">{count('ready')} ready</li>
                <li className="is-check">{count('confirm') + count('twice')} to confirm</li>
                <li>{count('none')} not matched</li>
                <li>{count('kept')} already have a photo</li>
                <li className="is-warn">{count('problem')} can't be read</li>
              </ul>
            </div>
            <fieldset className="go-pdi-mode">
              <legend>When the employee already has a photo</legend>
              <label><input type="radio" name="phi-mode" checked={mode === 'empty'} disabled={busy} onChange={() => setMode('empty')} />Keep their current photo</label>
              <label><input type="radio" name="phi-mode" checked={mode === 'replace'} disabled={busy} onChange={() => setMode('replace')} />Replace it with the new photo</label>
            </fieldset>
            <label className="go-pdi-filter"><input type="checkbox" checked={onlyAttention} onChange={e => setOnlyAttention(e.target.checked)} />Show only photos that need attention ({attention.length})</label>
            <ul className="go-pdi-list" aria-label="Photos to import">
              {shown.map(({ row, index, employee, status }) => (
                <li key={index} className={`go-pdi-row go-phi-row is-${status === 'problem' ? 'none' : status === 'kept' ? 'kept' : status}`}>
                  <div className="go-pdi-who go-phi-who">
                    {row.photo ? <img src={row.photo} alt="" className="go-phi-thumb" /> : <span className="go-phi-thumb is-empty" aria-hidden="true"><AlertTriangle size={18} /></span>}
                    <div><strong>{fileBase(row.fileName)}</strong><small>{row.fileName}</small></div>
                  </div>
                  {row.problem ? <p className="go-pdi-note is-warn go-phi-wide"><AlertTriangle size={14} aria-hidden="true" />{row.problem}</p> : <>
                    <div className="go-pdi-match">
                      <select aria-label={`HR Hub employee for ${row.fileName}`} value={row.employeeId || ''} disabled={busy} onChange={e => choose(index, e.target.value || null)}>
                        <option value="">— Skip this photo —</option>
                        {sortedPeople.map(p => <option key={p.id} value={p.id}>{p.full_name}{p.employee_id ? ` · ${p.employee_id}` : ''}</option>)}
                      </select>
                      {row.needsConfirm && row.employeeId && status !== 'twice' && <label className="go-pdi-confirm"><input type="checkbox" checked={row.confirmed} disabled={busy} onChange={e => confirm(index, e.target.checked)} />This is the right person</label>}
                      {status === 'twice' && <p className="go-pdi-note is-warn">This employee is chosen for another photo too. Keep one.</p>}
                      {status === 'none' && <p className="go-pdi-note">No employee chosen. Pick one, or the photo is skipped.</p>}
                    </div>
                    <div className="go-pdi-changes go-phi-result">
                      {employee && hasPhoto(employee) && <img src={employee.avatar_url} alt="" className="go-phi-thumb is-current" title="Current photo in HR Hub" />}
                      {employee && (status === 'kept'
                        ? <p className="go-pdi-muted">{employee.full_name} already has a photo. It is kept.</p>
                        : <p><span className="go-pdi-tag">{status === 'ready' ? 'Will' : 'Would'} {hasPhoto(employee) ? 'replace' : 'add'}</span>{hasPhoto(employee) ? `the current photo of ${employee.full_name}` : `photo for ${employee.full_name}`}</p>)}
                    </div>
                  </>}
                </li>
              ))}
            </ul>
            <div className="go-pdi-footer">
              <p>{ready.length ? `${ready.length} ${ready.length === 1 ? 'photo' : 'photos'} will be saved.` : 'No photos are ready yet.'} Other employees are not changed.</p>
              <button type="button" className="go-button go-button-secondary" disabled={busy} onClick={() => setRows([])}>Choose other photos</button>
              <button type="button" className="go-button go-button-primary" disabled={busy || !ready.length} onClick={() => void save()}>{busy ? 'Saving…' : `Save ${ready.length} ${ready.length === 1 ? 'photo' : 'photos'}`}</button>
            </div>
          </>
        )}
        {error && <p role="alert" className="go-pdi-error">{error}</p>}
        {(rows.length > 0 || !busy) && <p role="status" aria-live="polite" className="go-pdi-progress">{progress}</p>}
      </div>
    </Dialog>
  );
}
