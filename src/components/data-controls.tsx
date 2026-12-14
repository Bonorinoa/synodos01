import { useState } from 'react';
import { ArrowDownToLine, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { deleteRemoteNetwork, useCloudAccount } from '@/lib/cloud-sync';
import { evidenceCsv, exportBundle } from '@/lib/data-export';
import { slugify, today } from '@/lib/ingest';
import { activeArtifact } from '@/lib/network';
import { allArtifacts, deleteArtifact, wipeBrowserData } from '@/lib/workspace';

const save = (name: string, text: string, type: string) => { const url = URL.createObjectURL(new Blob([text], { type })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url); };

/** Export and permanent deletion. Deleting asks for a typed confirmation and says exactly what goes and what stays. */
export function DataControls() {
  const account = useCloudAccount(); const signedIn = !!account.session;
  const [scope, setScope] = useState<null | 'network' | 'all'>(null); const [typed, setTyped] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const title = activeArtifact.meta.title; const builtIn = activeArtifact.meta.id === 'seed';
  const open = (s: 'network' | 'all') => { setScope(s); setTyped(''); setError(null); };
  const remove = async () => {
    if (!scope || typed.trim() !== 'DELETE') return;
    setBusy(true); setError(null);
    try {
      if (scope === 'all') {
        // Account copies go first: if that fails, nothing in this browser is touched and the user can retry.
        if (signedIn) await deleteRemoteNetwork();
        wipeBrowserData();
      } else {
        if (signedIn) await deleteRemoteNetwork(activeArtifact.meta.id);
        deleteArtifact(activeArtifact.meta.id, { allowActive: true });
      }
      window.location.reload();
    } catch (e) { setError(`Nothing was deleted: ${e instanceof Error ? e.message : 'the account copies could not be removed.'}`); setBusy(false); }
  };
  return <section aria-label="Export and delete"><h3>Export &amp; delete</h3>
    <p className="blurb">Exports are complete copies: every link keeps its source addresses, retrieval dates, quotes, review decisions and identity records.</p>
    <div className="workspace-actions">
      <Button variant="outline" size="sm" onClick={() => save(`${slugify(title)}.network.json`, JSON.stringify(activeArtifact, null, 2), 'application/json')}><ArrowDownToLine size={13} />This network</Button>
      <Button variant="outline" size="sm" onClick={() => save(`synodos-export-${today()}.json`, JSON.stringify(exportBundle(allArtifacts()), null, 2), 'application/json')}><ArrowDownToLine size={13} />All my networks</Button>
      <Button variant="ghost" size="sm" onClick={() => save(`${slugify(title)}.evidence.csv`, evidenceCsv(activeArtifact), 'text/csv')}><ArrowDownToLine size={13} />Evidence table (CSV)</Button>
    </div>
    <p className="blurb">Either JSON file can be loaded again with “Upload network”. The CSV lists one row per source, for spreadsheets.</p>
    <div className="danger-zone">
      <strong>Delete permanently</strong>
      <div className="workspace-actions">
        <Button variant="outline" size="sm" onClick={() => open('network')}><Trash2 size={13} />Delete this network…</Button>
        <Button variant="outline" size="sm" onClick={() => open('all')}><Trash2 size={13} />Delete everything…</Button>
      </div>
      {scope && <div className="danger-confirm" role="group" aria-label="Confirm deletion">
        <p><strong>{scope === 'all' ? 'Delete all of your Synodos data?' : `Delete “${title}”?`}</strong> This cannot be undone. Download a copy first if you may want it back.</p>
        <ul>
          {scope === 'all' ? <li>Removed from this browser: every network, staged uploads, map settings, tour progress and privacy choices.</li> : <li>Removed from this browser: this network, with its evidence, review decisions and merge history.</li>}
          {signedIn ? <li>Removed from your account: {scope === 'all' ? 'every saved network, all share links, the record of who opened them, and the record of shared networks you opened' : 'the saved copy of this network and its share links'}.</li> : <li>You are signed out, so copies saved to an account are not touched. Sign in first to remove those too.</li>}
          {scope === 'all' && <li>Account saving, research and identity lookups are switched off again.</li>}
          {(scope === 'all' || builtIn) && <li>The built-in example map is part of the app; it returns in its original state.</li>}
          <li>Not removed: your sign-in itself, files you already downloaded, and logs kept by Google, ORCID, OpenAlex, Firecrawl or xAI.</li>
        </ul>
        <label>Type DELETE to confirm<input aria-label="Type DELETE to confirm" value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" /></label>
        <div className="workspace-actions"><Button variant="destructive" size="sm" disabled={busy || typed.trim() !== 'DELETE'} onClick={() => void remove()}>{busy ? 'Deleting…' : scope === 'all' ? 'Delete everything' : 'Delete this network'}</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => setScope(null)}>Cancel</Button></div>
        {error && <p className="workspace-error" role="alert">{error}</p>}
      </div>}
    </div>
  </section>;
}
