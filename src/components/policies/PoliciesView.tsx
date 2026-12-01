import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Download, ExternalLink, FileText, PencilLine, RefreshCw, Search, Trash2, UploadCloud } from 'lucide-react';
import { api } from '../../services/api';
import type { HrPolicy } from '../../types';
import { useWorkspace } from '../../context/WorkspaceContext';
import { useToast } from '../../context/ToastContext';
import { PageHeading } from '../common/WorkspaceUI';
import { Dialog } from '../common/Dialog';
import { LoadError, RefreshStatus } from '../common/LoadFeedback';
import { formatStamp } from '../../utils/brandDisplay';
import { MAX_POLICY_BYTES, MAX_POLICY_TITLE, POLICY_NEW_DAYS, cleanPolicyTitle, formatPolicySize, looksLikePdf, titleFromFileName } from '../../utils/policies';

const DAY = 24 * 60 * 60 * 1000;
/** "New" for a policy first published recently, "Updated" for a recent new version or rename. */
export function policyFreshness(policy: Pick<HrPolicy, 'uploaded_at' | 'updated_at'>, now = Date.now()): 'New' | 'Updated' | null {
  const recent = (value: string) => now - Date.parse(value) < POLICY_NEW_DAYS * DAY;
  if (recent(policy.uploaded_at)) return 'New';
  if (recent(policy.updated_at)) return 'Updated';
  return null;
}

async function checkPdf(file: File): Promise<string | null> {
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return 'Choose a PDF file. Word or image files must be saved as PDF first.';
  if (!file.size) return 'This file is empty. Choose another PDF.';
  if (file.size > MAX_POLICY_BYTES) return `This PDF is ${formatPolicySize(file.size)}. The limit is 10 MB, so please compress it first.`;
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  return looksLikePdf(head) ? null : 'This file is not a valid PDF. Open it and save it again as PDF.';
}

type Upload = { mode: 'new' } | { mode: 'replace'; policy: HrPolicy };

export const PoliciesView: React.FC = () => {
  const { isAdministration: canManage } = useWorkspace();
  const { showToast } = useToast();
  const [policies, setPolicies] = useState<HrPolicy[]>([]);
  const [state, setState] = useState<{ loading: boolean; ready: boolean; error: string }>({ loading: true, ready: false, error: '' });
  const [query, setQuery] = useState('');
  const [upload, setUpload] = useState<Upload | null>(null);
  const [renaming, setRenaming] = useState<HrPolicy | null>(null);
  const [deleting, setDeleting] = useState<HrPolicy | null>(null);

  const load = useCallback(async () => {
    setState(s => ({ ...s, loading: true, error: '' }));
    try { setPolicies(await api.getPolicies()); setState({ loading: false, ready: true, error: '' }); }
    catch (error) { setState(s => ({ loading: false, ready: s.ready, error: (error as Error).message })); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? policies.filter(p => p.title.toLowerCase().includes(q) || p.file_name.toLowerCase().includes(q)) : policies;
  }, [policies, query]);

  const saved = (policy: HrPolicy, message: string) => {
    setPolicies(list => [...list.filter(p => p.id !== policy.id), policy].sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true, sensitivity: 'base' })));
    showToast({ type: 'success', title: 'HR Policies updated', message });
  };

  return (
    <div className="go-policies space-y-6">
      <PageHeading eyebrow="Company policies" icon={BookOpen} title="HR Policies"
        description={canManage ? 'Publish policy PDFs for everyone. Employees can open and download them; only HR can change them.' : 'The company handbook and HR policies. Open any policy to read it, or download a copy.'} />

      <div className="go-policy-toolbar">
        <label className="go-policy-search">
          <Search size={17} aria-hidden="true" />
          <span className="sr-only">Search policies</span>
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search policies" />
        </label>
        <span className="go-policy-count">{policies.length} {policies.length === 1 ? 'document' : 'documents'}</span>
        {canManage && <button type="button" className="go-button go-button-primary" onClick={() => setUpload({ mode: 'new' })}><UploadCloud size={18} />Upload policy</button>}
      </div>

      {state.error && <LoadError message={state.ready ? 'Could not refresh HR Policies. The list below may be out of date.' : 'Could not load HR Policies.'} onRetry={() => void load()} />}
      <RefreshStatus active={state.loading && state.ready} />
      {!state.ready && !state.error && <p className="go-refresh-status" role="status">Loading HR Policies…</p>}

      {state.ready && (shown.length === 0 ? (
        <div className="go-policy-empty">
          <span><BookOpen size={26} /></span>
          <h2>{query ? 'No policy matches your search' : canManage ? 'No policies yet' : 'HR has not published any policies yet'}</h2>
          <p>{query ? 'Try another word, or clear the search.' : canManage ? 'Upload the company handbook and other policy PDFs so everyone can read them.' : 'Check back soon, or ask HR for the policy you need.'}</p>
          {query ? <button type="button" className="go-button go-button-secondary" onClick={() => setQuery('')}>Clear search</button>
            : canManage && <button type="button" className="go-button go-button-primary" onClick={() => setUpload({ mode: 'new' })}><UploadCloud size={18} />Upload policy</button>}
        </div>
      ) : (
        <section className={`go-policy-list${canManage ? ' can-manage' : ''}`} aria-label="HR policies">
          <div className="go-policy-head" aria-hidden="true"><span>Name</span><span>Updated</span><span>Updated by</span><span>Size</span><span /></div>
          <ul>
            {shown.map(policy => {
              const fresh = policyFreshness(policy);
              return (
                <li key={policy.id} className="go-policy-row">
                  <div className="go-policy-name">
                    <span className="go-policy-icon" aria-hidden="true"><FileText size={19} /><b>PDF</b></span>
                    <div>
                      <a href={policy.file_url} target="_blank" rel="noopener noreferrer">{policy.title}</a>
                      <small>{policy.file_name}{fresh && <span className={`go-chip go-policy-fresh${fresh === 'New' ? ' is-new' : ''}`}>{fresh}</span>}</small>
                    </div>
                  </div>
                  <span className="go-policy-meta" data-label="Updated">{formatStamp(policy.updated_at)}</span>
                  <span className="go-policy-meta" data-label="Updated by"><span className="go-chip">{policy.updated_by_name}</span></span>
                  <span className="go-policy-meta" data-label="Size">{formatPolicySize(policy.file_size)}</span>
                  <div className="go-policy-actions">
                    <a className="go-button go-button-secondary go-button-sm" href={policy.file_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} />Open</a>
                    <a className="go-policy-icon-button" href={`${policy.file_url}?download=1`} download={policy.file_name} aria-label={`Download ${policy.title}`} title="Download"><Download size={17} /></a>
                    {canManage && <>
                      <button type="button" className="go-policy-icon-button" onClick={() => setUpload({ mode: 'replace', policy })} aria-label={`Upload a new version of ${policy.title}`} title="Upload new version"><RefreshCw size={17} /></button>
                      <button type="button" className="go-policy-icon-button" onClick={() => setRenaming(policy)} aria-label={`Rename ${policy.title}`} title="Rename"><PencilLine size={17} /></button>
                      <button type="button" className="go-policy-icon-button is-danger" onClick={() => setDeleting(policy)} aria-label={`Delete ${policy.title}`} title="Delete"><Trash2 size={17} /></button>
                    </>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {upload && <UploadDialog upload={upload} existing={policies} onClose={() => setUpload(null)}
        onDone={(policy, notified) => { setUpload(null); saved(policy, upload.mode === 'new' ? `"${policy.title}" is published${notified ? ' and employees were notified' : ''}.` : `A new version of "${policy.title}" is live${notified ? ' and employees were notified' : ''}.`); }} />}
      {renaming && <RenameDialog policy={renaming} existing={policies} onClose={() => setRenaming(null)} onDone={policy => { setRenaming(null); saved(policy, `Renamed to "${policy.title}".`); }} />}
      {deleting && <DeleteDialog policy={deleting} onClose={() => setDeleting(null)}
        onDone={() => { const gone = deleting; setDeleting(null); setPolicies(list => list.filter(p => p.id !== gone.id)); showToast({ type: 'info', title: 'Policy deleted', message: `"${gone.title}" was removed from HR Policies.` }); }} />}
    </div>
  );
};

function UploadDialog({ upload, existing, onClose, onDone }: { upload: Upload; existing: HrPolicy[]; onClose: () => void; onDone: (policy: HrPolicy, notified: boolean) => void }) {
  const replacing = upload.mode === 'replace' ? upload.policy : null;
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [notify, setNotify] = useState(!replacing);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const busy = progress !== null;

  const choose = async (picked: File | undefined) => {
    if (!picked) return;
    const problem = await checkPdf(picked);
    if (problem) { setFile(null); setError(problem); return; }
    setError(''); setFile(picked);
    if (!replacing && !titleTouched) setTitle(titleFromFileName(picked.name));
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file) return setError('Choose the PDF to upload.');
    let cleanTitle = '';
    if (!replacing) {
      try { cleanTitle = cleanPolicyTitle(title); } catch (e) { return setError((e as Error).message); }
      if (existing.some(p => p.title.toLowerCase() === cleanTitle.toLowerCase())) return setError(`A policy called "${cleanTitle}" already exists. Use its "Upload new version" button instead.`);
    }
    setError(''); setProgress(0);
    try {
      const policy = replacing ? await api.replacePolicyFile(replacing.id, file, notify, setProgress) : await api.uploadPolicy(file, cleanTitle, notify, setProgress);
      onDone(policy, notify);
    } catch (e) { setError((e as Error).message); setProgress(null); }
  };

  return (
    <Dialog title={replacing ? 'Upload a new version' : 'Upload policy'} onClose={() => { if (!busy) onClose(); }} busy={busy} className="go-policy-dialog">
      <form onSubmit={submit} className="go-policy-form">
        {replacing && <p className="go-policy-note">Replaces the file for <strong>{replacing.title}</strong>. Everyone sees the new version straight away; the old file is removed.</p>}
        <div className={`go-policy-drop${dragging ? ' is-dragging' : ''}${file ? ' has-file' : ''}`}
          onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); if (!busy) void choose(e.dataTransfer.files[0]); }}>
          <UploadCloud size={28} aria-hidden="true" />
          {file ? <p><strong>{file.name}</strong><span>{formatPolicySize(file.size)}</span></p> : <p><strong>Drop a PDF here</strong><span>or choose a file · PDF only, up to 10 MB</span></p>}
          <button type="button" className="go-button go-button-secondary go-button-sm" onClick={() => input.current?.click()} disabled={busy}>{file ? 'Choose another file' : 'Choose PDF'}</button>
          <input ref={input} id="policy-file" type="file" accept="application/pdf,.pdf" hidden onChange={e => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        {!replacing && <label className="go-policy-field">
          <span>Title</span>
          <input id="policy-title" value={title} maxLength={MAX_POLICY_TITLE} disabled={busy} placeholder="e.g. Work From Home (WFH) Policy"
            onChange={e => { setTitle(e.target.value); setTitleTouched(true); }} />
          <small>This is the name employees see. It must be different from the other policies.</small>
        </label>}
        <label className="go-policy-check">
          <input type="checkbox" checked={notify} disabled={busy} onChange={e => setNotify(e.target.checked)} />
          <span>Let employees know with a notification</span>
        </label>
        {error && <p className="go-policy-error" role="alert">{error}</p>}
        {busy && <div className="go-policy-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((progress || 0) * 100)}>
          <span style={{ width: `${Math.max(4, Math.round((progress || 0) * 100))}%` }} />
          <small>{(progress || 0) < 1 ? `Uploading… ${Math.round((progress || 0) * 100)}%` : 'Saving…'}</small>
        </div>}
        <footer>
          <button type="button" className="go-button go-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="go-button go-button-primary" disabled={busy || !file}><UploadCloud size={17} />{busy ? 'Uploading…' : replacing ? 'Upload new version' : 'Publish policy'}</button>
        </footer>
      </form>
    </Dialog>
  );
}

function RenameDialog({ policy, existing, onClose, onDone }: { policy: HrPolicy; existing: HrPolicy[]; onClose: () => void; onDone: (policy: HrPolicy) => void }) {
  const [title, setTitle] = useState(policy.title);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    let clean = '';
    try { clean = cleanPolicyTitle(title); } catch (e) { return setError((e as Error).message); }
    if (existing.some(p => p.id !== policy.id && p.title.toLowerCase() === clean.toLowerCase())) return setError(`A policy called "${clean}" already exists.`);
    setBusy(true); setError('');
    try { onDone(await api.renamePolicy(policy.id, clean)); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <Dialog title="Rename policy" onClose={() => { if (!busy) onClose(); }} busy={busy} className="go-policy-dialog">
      <form onSubmit={submit} className="go-policy-form">
        <label className="go-policy-field"><span>Title</span><input id="policy-rename" value={title} maxLength={MAX_POLICY_TITLE} disabled={busy} onChange={e => setTitle(e.target.value)} autoFocus /></label>
        {error && <p className="go-policy-error" role="alert">{error}</p>}
        <footer>
          <button type="button" className="go-button go-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="go-button go-button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </footer>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ policy, onClose, onDone }: { policy: HrPolicy; onClose: () => void; onDone: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true); setError('');
    try { await api.deletePolicy(policy.id); onDone(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <Dialog title="Delete this policy?" onClose={() => { if (!busy) onClose(); }} busy={busy} className="go-policy-dialog">
      <div className="go-policy-form">
        <p className="go-policy-note"><strong>{policy.title}</strong> will be removed for everyone, and the PDF will be deleted. This cannot be undone. Keep a copy if you may need it later.</p>
        {error && <p className="go-policy-error" role="alert">{error}</p>}
        <footer>
          <button type="button" className="go-button go-button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="go-button go-policy-delete" onClick={remove} disabled={busy}><Trash2 size={17} />{busy ? 'Deleting…' : 'Delete policy'}</button>
        </footer>
      </div>
    </Dialog>
  );
}
