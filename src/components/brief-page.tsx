import { useEffect, useMemo, useState } from 'react';
import { getRouteApi, Link } from '@tanstack/react-router';
import { ArrowDownToLine, Check, Copy, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { activeArtifact, edgeCost, edges, egoId, nodeById, refreshActiveNetwork } from '@/lib/network';
import { buildBrief, briefMarkdown, stepNote, BRIEF } from '@/lib/brief';
import { normalizeLabel, slugify, today } from '@/lib/ingest';
import { withApprovals } from '@/lib/approved-fernando';
import { saveArtifact } from '@/lib/workspace';

const route = getRouteApi('/brief');
const name = (id: string) => id === egoId ? 'You' : nodeById.get(id)?.label ?? id;
const links = (routes: { edges: unknown[] }[]) => { const n = Math.min(...routes.map(r => r.edges.length)); return `${n} ${n === 1 ? 'link' : 'links'}`; };
const common = new Set(['with', 'from', 'that', 'this', 'their', 'between', 'evidence', 'using', 'based', 'under', 'about', 'effects', 'effect', 'study', 'analysis', 'approach', 'model', 'models', 'authors', 'indexed', 'works', 'coauthored', 'untitled']);

/** Words that recur in recorded source titles: honest starting points, taken from the network itself. */
function suggestedTopics() {
  const counts = new Map<string, number>();
  for (const e of edges) for (const p of e.evidence.provenance ?? []) for (const w of new Set(normalizeLabel(p.title ?? '').split(' '))) if (w.length >= 6 && !common.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
  return [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);
}

export function BriefPage() {
  const { topic = '' } = route.useSearch(); const navigate = route.useNavigate();
  const [draft, setDraft] = useState(topic); const [revision, setRevision] = useState(0); const [showAll, setShowAll] = useState(false); const [copied, setCopied] = useState(false);
  // The owner's approved findings are part of the real network even when this page is opened first.
  useEffect(() => { const approved = withApprovals(activeArtifact); if (approved !== activeArtifact) { saveArtifact(approved); refreshActiveNetwork(); setRevision(v => v + 1); } }, []);
  useEffect(() => { setDraft(topic); setShowAll(false); }, [topic]);
  const brief = useMemo(() => topic.trim() ? buildBrief(activeArtifact, edges, topic, edgeCost) : null, [topic, revision]);
  const suggestions = useMemo(suggestedTopics, [revision]);
  const go = (value: string) => void navigate({ to: '.', search: value.trim() ? { topic: value.trim() } : {} });
  const markdown = () => brief ? briefMarkdown(activeArtifact, brief, today()) : '';
  const download = () => { const url = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown' })); const a = document.createElement('a'); a.href = url; a.download = `collaborator-brief-${slugify(topic)}.md`; a.click(); URL.revokeObjectURL(url); };
  const shown = brief ? (showAll ? brief.people : brief.people.slice(0, 10)) : [];
  return <main className="people-page brief-page">
    <header><Link to="/">← Back to map</Link><h1>Collaborator brief</h1>
      <p>Name a topic. Synodos lists the people in <strong>{activeArtifact.meta.title}</strong> whose recorded evidence mentions it — paper titles, project names and profile notes — with the source behind each mention and the recorded links between you and them.</p>
      <form className="people-controls" onSubmit={e => { e.preventDefault(); go(draft); }}>
        <input aria-label="Topic" placeholder="e.g. experimental economics" value={draft} onChange={e => setDraft(e.target.value)} />
        <button type="submit" aria-pressed="true">Build brief</button>
      </form>
      {suggestions.length > 0 && <div className="brief-suggestions"><span>Often in your sources:</span>{suggestions.map(s => <button key={s} onClick={() => go(s)}>{s}</button>)}</div>}
    </header>
    {!brief ? <p className="brief-note">The brief searches only what this network already records. It does not look anything up online and it does not rate anyone’s expertise.</p>
      : !brief.terms.length ? <p className="brief-note" role="status">Use a topic word of three letters or more.</p>
      : !brief.people.length ? <p className="brief-note" role="status">No recorded evidence in this network mentions “{brief.topic}”. Try a broader word, or add sources through research in Your data. Nobody is suggested without a recorded mention.</p>
      : <>
        <div className="brief-summary" role="status"><p><strong>{brief.people.length} {brief.people.length === 1 ? 'person' : 'people'}</strong> with recorded evidence mentioning “{brief.topic}”.</p>
          <span><Button variant="outline" size="sm" onClick={download}><ArrowDownToLine size={13} />Download brief</Button><Button variant="ghost" size="sm" onClick={() => { void navigator.clipboard.writeText(markdown()); setCopied(true); setTimeout(() => setCopied(false), 1600); }}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? 'Copied' : 'Copy'}</Button></span></div>
        <p className="brief-note">A match means the topic words appear in a recorded source. Routes are chains of recorded links, ranked by evidence strength — not introductions, and not proof that anyone knows anyone personally.</p>
        <ol className="brief-list">{shown.map((p, i) => <li key={p.id} className="brief-card">
          <h2><span className="hop-tag">{i + 1}</span>{p.label}{p.routes.length > 0 && <small> · {links(p.routes)} from you</small>}</h2>
          <p className="brief-terms">Topic words found: {p.matched.join(', ')}{p.matched.length < brief.terms.length && <> · not found: {brief.terms.filter(t => !p.matched.includes(t)).join(', ')}</>}</p>
          <h3>Why they appear</h3>
          <ul className="brief-evidence">{p.evidence.slice(0, BRIEF.evidencePerPerson).map((e, k) => <li key={k}>
            <span>“{e.text}”</span>
            <small>{e.basis ? `${e.basis.replaceAll('_', ' ')}${e.with ? ` with ${e.with === nodeById.get(egoId)?.label ? 'you' : e.with}` : ''}` : 'profile note'}{e.pending && ' · awaiting your review'}{e.retrieved_at && ` · retrieved ${e.retrieved_at}`} · {e.url ? <a href={e.url} target="_blank" rel="noreferrer">source <ExternalLink size={10} /></a> : 'no source recorded'}</small>
          </li>)}{p.evidence.length > BRIEF.evidencePerPerson && <li><small>+ {p.evidence.length - BRIEF.evidencePerPerson} more recorded mentions (all are in the downloaded brief)</small></li>}</ul>
          <h3>Recorded routes from you</h3>
          {!p.routes.length ? <p className="brief-terms">No recorded route within {BRIEF.maxHops} links. They are in the network, but nothing recorded connects them to your first contacts.</p>
            : <ol className="brief-routes">{p.routes.map((r, n) => <li key={n}>
              <div className="brief-route">{r.nodes.map((id, k) => <span key={id}>{k > 0 && <i aria-hidden="true">→</i>}<b>{name(id)}</b></span>)}</div>
              <ul>{r.edges.map((e, k) => <li key={e.id}><small>{name(r.nodes[k]!)} ↔ {name(r.nodes[k + 1]!)}: {stepNote(e)}{e.evidence.urls[0] && <> · <a href={e.evidence.urls[0]} target="_blank" rel="noreferrer">source <ExternalLink size={10} /></a></>}</small></li>)}</ul>
            </li>)}</ol>}
        </li>)}</ol>
        {brief.people.length > shown.length && <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>Show all {brief.people.length}</Button>}
      </>}
  </main>;
}
