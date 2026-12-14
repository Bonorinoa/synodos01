import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { ExternalLink, GitMerge, Search, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PrivacyChoices } from '@/components/privacy-choices';
import { supabase } from '@/integrations/supabase/client';
import { findOrcid } from '@/lib/identity.functions';
import { clearOrcid, dismissCandidates, duplicateSuggestions, markDistinct, mergeConflict, mergePeople, orcidUrl, queueCandidates, setOrcid, undoMerge } from '@/lib/identity';
import { validateArtifact } from '@/lib/ingest';
import { refreshActiveNetwork } from '@/lib/network';
import { readPrivacy } from '@/lib/privacy';
import type { Artifact } from '@/lib/schema';
import { loadOwnActiveArtifact, saveArtifact } from '@/lib/workspace';

const BATCH = 10;
const reasons = { orcid: 'Both records carry the same ORCID iD', catalog: 'Both records point to the same OpenAlex author record', name: 'Similar names — check before merging' } as const;

/** ORCID iDs, the owner's identity review queue and reversible merges for the network in use. */
export function IdentityPage() {
  const find = useServerFn(findOrcid);
  const [artifact, setArtifact] = useState<Artifact>(loadOwnActiveArtifact);
  const [error, setError] = useState<string | null>(null); const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string[]>([]); const [q, setQ] = useState(''); const [edit, setEdit] = useState<Record<string, string>>({});
  const [pick, setPick] = useState({ keep: '', drop: '' });
  const label = (id: string) => artifact.nodes.find(n => n.id === id)?.label ?? id;
  const people = useMemo(() => artifact.nodes.filter(n => n.kind === 'person').sort((a, b) => a.label.localeCompare(b.label)), [artifact]);
  const duplicates = useMemo(() => duplicateSuggestions(artifact), [artifact]);
  const queue = artifact.identity?.queue ?? []; const merges = artifact.identity?.merges ?? [];
  const commit = (next: Artifact, message?: string) => { saveArtifact(validateArtifact(next)); refreshActiveNetwork(); setArtifact(next); setError(null); setNote(message ?? null); };
  const apply = (fn: (a: Artifact) => Artifact, message?: string) => { try { commit(fn(artifact), message); } catch (e) { setNote(null); setError(e instanceof Error ? e.message : 'That change could not be saved.'); } };

  const lookup = async (ids: string[]) => {
    setNote(null);
    if (!readPrivacy().identity) return setError('Identity lookups are off. Turn on “Allow identity lookups” under Privacy choices on this page first. You can still type an ORCID iD by hand.');
    const { data: auth } = await supabase.auth.getSession();
    if (!auth.session) return setError('Sign in from the command panel on the map to look up ORCID records. You can still type an ORCID iD by hand.');
    setBusy(ids); setError(null);
    try {
      const res = await find({ data: { consent: true, people: ids.map(id => { const n = artifact.nodes.find(x => x.id === id)!; return { id, name: n.label, ...(n.catalog_id ? { catalogId: n.catalog_id } : {}) }; }) } });
      if (!res.ok) throw new Error(res.error);
      let next = artifact; let linked = 0, queued = 0, none = 0, failed = 0;
      for (const r of res.results) {
        if (r.error) { failed++; continue; }
        try {
          // Only an identifier already on the record links automatically; every name match waits for review.
          if (r.linked) { next = setOrcid(next, r.id, r.linked.orcid, { method: 'catalog', url: r.linked.url, note: 'Listed on this person’s OpenAlex author record.' }); linked++; }
          else { const before = next.identity?.queue?.find(e => e.node === r.id)?.candidates.length ?? 0; next = queueCandidates(next, r.id, r.candidates); const now = next.identity?.queue?.find(e => e.node === r.id)?.candidates.length ?? 0; if (now) queued++; else if (!before) none++; }
        } catch { failed++; }
      }
      commit(next, [`Checked ${res.results.length} ${res.results.length === 1 ? 'person' : 'people'}.`, linked ? `${linked} linked through their OpenAlex record.` : '', queued ? `${queued} with possible matches waiting for your review.` : '', none ? `${none} with no new ORCID record found under that name.` : '', failed ? `${failed} could not be checked.` : ''].filter(Boolean).join(' '));
    } catch (e) { setError(e instanceof Error ? e.message : 'The lookup failed. Nothing was changed.'); }
    finally { setBusy([]); }
  };
  const missing = people.filter(p => !p.orcid && !queue.some(e => e.node === p.id));
  const shown = people.filter(p => !q || `${p.label} ${(p.aliases ?? []).join(' ')} ${p.orcid ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const keepNode = artifact.nodes.find(n => n.id === pick.keep), dropNode = artifact.nodes.find(n => n.id === pick.drop);
  const conflict = keepNode && dropNode ? mergeConflict(artifact, keepNode, dropNode) : null;
  const merge = (keep: string, drop: string) => apply(a => mergePeople(a, keep, drop), `Merged “${label(drop)}” into “${label(keep)}”. You can undo this under Merge history.`);

  return <main className="people-page identity-page">
    <header><Link to="/">← Back to map</Link><h1>People &amp; identities</h1>
      <p>{people.length} people in <strong>{artifact.meta.title}</strong> · {people.filter(p => p.orcid).length} with an ORCID iD · {people.filter(p => p.catalog_id).length} with an OpenAlex record. An ORCID iD pins a record to one real person, so namesakes stay apart and shared networks can recognise the same person.</p>
      {error && <p className="workspace-error" role="alert">{error}</p>}{note && <p className="brief-note" role="status">{note}</p>}
    </header>

    <section aria-label="Needs your review"><h2>Needs your review <small>{queue.length + duplicates.length}</small></h2>
      {!queue.length && !duplicates.length && <p className="brief-note">Nothing is waiting. Name matches from a lookup and possible duplicate records appear here; nothing is ever applied from a name alone.</p>}
      {queue.map(entry => <article key={entry.node} className="id-card">
        <h3>Is one of these <strong>{label(entry.node)}</strong>?</h3>
        <p className="brief-terms">Found by name in the ORCID registry on {entry.found_at.slice(0, 10)}. Namesakes are common — open the record and check before confirming.</p>
        <ul>{entry.candidates.map(c => <li key={c.orcid}>
          <div><b>{c.name}</b> <a href={c.url} target="_blank" rel="noreferrer">{c.orcid} <ExternalLink size={10} /></a><small>{c.institutions.length ? c.institutions.join(' · ') : 'No public affiliations on the record'}</small></div>
          <div className="id-actions"><Button size="sm" variant="secondary" onClick={() => apply(a => setOrcid(a, entry.node, c.orcid, { method: 'owner', url: c.url, note: 'Confirmed by the owner from an ORCID registry name match.' }), `ORCID iD saved for ${label(entry.node)}.`)}>This is them</Button><Button size="sm" variant="ghost" onClick={() => apply(a => dismissCandidates(a, entry.node, [c.orcid]))}>Not them</Button></div>
        </li>)}</ul>
        <Button size="sm" variant="ghost" onClick={() => apply(a => dismissCandidates(a, entry.node))}>None of these</Button>
      </article>)}
      {duplicates.map(d => <article key={d.key} className="id-card">
        <h3>Same person? <strong>{label(d.a)}</strong> and <strong>{label(d.b)}</strong></h3>
        <p className="brief-terms">{reasons[d.reason]}. Merging moves every link onto the record you keep and can be undone.</p>
        <div className="id-actions"><Button size="sm" variant="secondary" onClick={() => merge(d.a, d.b)}><GitMerge size={13} />Keep “{label(d.a)}”</Button><Button size="sm" variant="secondary" onClick={() => merge(d.b, d.a)}><GitMerge size={13} />Keep “{label(d.b)}”</Button><Button size="sm" variant="ghost" onClick={() => apply(a => markDistinct(a, d.a, d.b))}>Different people</Button></div>
      </article>)}
    </section>

    <section aria-label="People"><h2>People</h2>
      <div className="people-controls"><input aria-label="Filter people" placeholder="Filter by name or ORCID iD…" value={q} onChange={e => setQ(e.target.value)} />
        <Button variant="outline" size="sm" disabled={busy.length > 0 || !missing.length} onClick={() => void lookup(missing.slice(0, BATCH).map(p => p.id))}><Search size={13} />{busy.length > 1 ? 'Looking up…' : `Look up the next ${Math.min(BATCH, missing.length)} without an ORCID iD`}</Button></div>
      <details className="id-privacy"><summary>Privacy choices{!readPrivacy().identity ? ' · identity lookups are off' : ''}</summary><PrivacyChoices /></details>
      <ul className="id-list">{shown.map(p => <li key={p.id}>
        <div><b>{p.label}</b>{p.id === artifact.meta.ego && <span className="hop-tag">You</span>}{p.aliases?.length ? <small>Also recorded as {p.aliases.join(', ')}</small> : null}{p.catalog_id && <small>OpenAlex {p.catalog_id.replace('openalex:', '')}</small>}</div>
        {p.orcid ? <div className="id-actions"><a href={orcidUrl(p.orcid)} target="_blank" rel="noreferrer">ORCID {p.orcid} <ExternalLink size={10} /></a><small>{p.orcid_evidence?.method === 'catalog' ? 'from their OpenAlex record' : 'confirmed by you'}{p.orcid_evidence ? ` · ${p.orcid_evidence.recorded_at.slice(0, 10)}` : ''}</small><Button size="sm" variant="ghost" onClick={() => apply(a => clearOrcid(a, p.id), `ORCID iD removed from ${p.label}.`)}>Remove</Button></div>
          : <form className="id-actions" onSubmit={e => { e.preventDefault(); apply(a => setOrcid(a, p.id, edit[p.id] ?? '', { method: 'owner', note: 'Entered by the owner.' }), `ORCID iD saved for ${p.label}.`); }}>
            <input aria-label={`ORCID iD for ${p.label}`} placeholder="0000-0000-0000-0000" value={edit[p.id] ?? ''} onChange={e => setEdit({ ...edit, [p.id]: e.target.value })} />
            <Button type="submit" size="sm" variant="outline" disabled={!(edit[p.id] ?? '').trim()}>Save</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy.length > 0} onClick={() => void lookup([p.id])}><Search size={13} />{busy.includes(p.id) ? 'Looking…' : 'Find ORCID'}</Button>
          </form>}
      </li>)}{!shown.length && <li><small>No one matches that filter.</small></li>}</ul>
    </section>

    <section aria-label="Merge two records"><h2>Merge two records</h2>
      <p className="brief-note">Use this when one person appears twice. Every link moves to the record you keep, the other name is remembered so later imports find the kept record, and the merge can be undone.</p>
      <div className="people-controls">
        <select aria-label="Record to keep" value={pick.keep} onChange={e => setPick({ ...pick, keep: e.target.value })}><option value="">Keep…</option>{people.filter(p => p.id !== artifact.meta.ego).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
        <select aria-label="Record to fold in" value={pick.drop} onChange={e => setPick({ ...pick, drop: e.target.value })}><option value="">Fold in…</option>{people.filter(p => p.id !== artifact.meta.ego && p.id !== pick.keep).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
        <Button size="sm" disabled={!keepNode || !dropNode || !!conflict} onClick={() => { merge(pick.keep, pick.drop); setPick({ keep: '', drop: '' }); }}><GitMerge size={13} />Merge</Button>
      </div>
      {conflict && <p className="workspace-error" role="alert">{conflict}</p>}
      <h3>Merge history <small>{merges.length}</small></h3>
      {!merges.length ? <p className="brief-note">No merges yet.</p> : <ul className="id-list">{[...merges].reverse().map((m, i) => <li key={m.id}>
        <div><b>{m.removed.label}</b> → {label(m.kept)}<small>Merged {m.merged_at.slice(0, 10)}</small></div>
        <div className="id-actions">{i === 0 ? <Button size="sm" variant="outline" onClick={() => apply(a => undoMerge(a, m.id), `“${m.removed.label}” is a separate record again, with its original links.`)}><Undo2 size={13} />Undo</Button> : <small>Undo the newer merge first</small>}</div>
      </li>)}</ul>}
    </section>
  </main>;
}
