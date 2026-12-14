import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { artifactSchema, type Artifact } from '@/lib/schema';
import { loadArtifact, readIndex, saveArtifact } from '@/lib/workspace';
import { readPrivacy, setPrivacyScope } from '@/lib/privacy';

export type Access = 'signed_out' | 'checking' | 'owner' | 'tester' | 'none';
type State = { session: Session | null; access: Access; syncedAt: string | null; error: string | null };
let state: State = { session: null, access: 'checking', syncedAt: null, error: null };
const listeners = new Set<(s: State) => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; listeners.forEach(l => l(state)); };
let pulling = false;

const stamp = (a: Artifact) => Date.parse(a.meta.updated_at) || 0;

/** Accounts mirror browser networks: newest copy wins on sign-in, every later save is pushed. */
async function pullAndMerge(userId: string) {
  if (!readPrivacy().cloudSync) return;
  pulling = true;
  try {
    const { data, error } = await supabase.from('networks').select('id,data,updated_at');
    if (error) throw error;
    const remote = new Map<string, Artifact>();
    for (const row of data ?? []) { const p = artifactSchema.safeParse(row.data); if (p.success) remote.set(row.id, p.data); }
    const active = readIndex().active;
    for (const [id, art] of remote) { if (!readPrivacy().cloudSync || state.session?.user.id !== userId) return; const local = loadArtifact(id); if (!local || stamp(art) > stamp(local) || (id === 'seed' && local.meta.origin === 'seed' && art.edges.length > local.edges.length)) saveArtifact(art, id === active); }
    for (const meta of readIndex().artifacts) { const local = loadArtifact(meta.id); const r = remote.get(meta.id); if (local && (!r || stamp(local) > stamp(r))) await push(userId, local); }
    set({ syncedAt: new Date().toISOString(), error: null });
  } catch (e) { set({ error: e instanceof Error ? e.message : 'Could not sync your networks.' }); }
  finally { pulling = false; }
}
async function push(userId: string, artifact: Artifact) {
  if (!readPrivacy().cloudSync || state.session?.user.id !== userId) return;
  const { error } = await supabase.from('networks').upsert({ user_id: userId, id: artifact.meta.id, data: artifact as never, updated_at: new Date().toISOString() });
  if (error) set({ error: error.message }); else set({ syncedAt: new Date().toISOString(), error: null });
}
/** Removes the caller's saved copies (one network, or all when no id is given) with their share links. Works whatever the saving choice is. */
export async function deleteRemoteNetwork(id?: string) {
  if (!state.session?.user.id) return null;
  const { data, error } = await supabase.rpc('delete_my_network_data', id ? { _network_id: id } : {});
  if (error) throw new Error(error.message);
  return data as { networks: number; shares: number; views: number };
}

async function onSession(session: Session | null) {
  set({ session, access: session ? 'checking' : 'signed_out', syncedAt: null, error: null });
  setPrivacyScope(session?.user.id);
  if (!session) return;
  const { data, error } = await supabase.rpc('claim_access');
  if (error) { set({ access: 'none', error: error.message }); return; }
  const access = (data as Access) ?? 'none';
  set({ access });
  if (access === 'owner' || access === 'tester') await pullAndMerge(session.user.id);
}

let started = false;
export function startCloudSync() {
  if (started || typeof window === 'undefined') return; started = true;
  supabase.auth.onAuthStateChange((event, session) => { if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'INITIAL_SESSION') setTimeout(() => void onSession(session), 0); });
  window.addEventListener('an:artifact-deleted', e => { deleteRemoteNetwork((e as CustomEvent<string>).detail).catch(err => set({ error: err instanceof Error ? err.message : 'Could not delete the account copy.' })); });
  window.addEventListener('an:privacy-changed', () => {
    const uid = state.session?.user.id;
    if (uid && readPrivacy().cloudSync && !pulling && ['owner', 'tester'].includes(state.access)) void pullAndMerge(uid);
  });
  window.addEventListener('an:artifact-saved', e => {
    const id = (e as CustomEvent<string | undefined>).detail; const uid = state.session?.user.id;
    if (pulling || !readPrivacy().cloudSync || !id || !uid || !['owner', 'tester'].includes(state.access)) return;
    const art = loadArtifact(id); if (art) void push(uid, art);
  });
}
export function useCloudAccount() {
  const [s, setS] = useState(state);
  useEffect(() => { listeners.add(setS); setS(state); return () => { listeners.delete(setS); }; }, []);
  return s;
}
