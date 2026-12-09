import { useEffect, useState } from "react";
import { getBrain, listBrains, type BrainDetailResponse, type CloudBrain } from "@/lib/api/brains";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/auth/AuthContext";
import {
  brainCollaborationApi,
  type SharedBrainSummary,
  type CollaboratorBrainDetail,
} from "@/lib/api/community";

const PAGE_SIZE = 30;
type Result<T> = { key: string; value: T | null };
/** Public-only, server-backed view. It never reads device-local brain caches. */
export function PublicBrainLibrary() {
  const [page, setPage] = useState(0);
  const [list, setList] = useState<Result<{items: CloudBrain[]; hasMore: boolean}> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Result<BrainDetailResponse> | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [network, setNetwork] = useState(() => ({ online: typeof navigator === "undefined" || navigator.onLine !== false, generation: 0 }));
  const { user } = useAuth();
  const [sharedItems, setSharedItems] = useState<Result<SharedBrainSummary[]> | null>(null);
  const [selectedSharedId, setSelectedSharedId] = useState<string | null>(null);
  const [sharedDetail, setSharedDetail] = useState<Result<CollaboratorBrainDetail> | null>(null);
  const [sharedRefresh, setSharedRefresh] = useState(0);
  const listKey = `${page}:${refresh}:${network.generation}`;
  const detailKey = `${selected}:${network.generation}`;
  const visibleList = list?.key === listKey ? list.value : undefined;
  const visibleDetail = detail?.key === detailKey ? detail.value : undefined;

  useEffect(() => {
    const online = () => setNetwork(n => ({online:true,generation:n.generation+1}));
    const offline = () => setNetwork(n => ({online:false,generation:n.generation+1}));
    window.addEventListener("online", online); window.addEventListener("offline", offline);
    return () => { window.removeEventListener("online", online); window.removeEventListener("offline", offline); };
  }, []);
  const sharedKey = `${user?.uid ?? user?.id ?? "guest"}:${sharedRefresh}:${network.generation}`;
  const visibleSharedItems = sharedItems?.key === sharedKey ? sharedItems.value : undefined;
  const sharedDetailKey = `${selectedSharedId}:${network.generation}`;
  const visibleSharedDetail = sharedDetail?.key === sharedDetailKey ? sharedDetail.value : undefined;

  useEffect(() => {
    if (!network.online || !user) return;
    let active = true;
    void brainCollaborationApi.listShared()
      .then(result => {
        if (!active) return;
        if (!Array.isArray(result.brains) || result.source !== "supabase") throw new Error("Unverified shared Brain list");
        setSharedItems({ key: sharedKey, value: result.brains });
      })
      .catch(() => {
        if (active) setSharedItems({ key: sharedKey, value: null });
      });
    return () => { active = false; };
  }, [sharedKey, network.online, user]);

  useEffect(() => {
    if (!selectedSharedId || !network.online || !user) return;
    let active = true;
    void brainCollaborationApi.getSharedBrain(selectedSharedId)
      .then(result => {
        if (!active) return;
        if (!result?.brain || result.brain.id !== selectedSharedId || !Array.isArray(result.nodes) || result.source !== "supabase") {
          throw new Error("Unverified shared Brain detail");
        }
        setSharedDetail({ key: sharedDetailKey, value: result });
      })
      .catch(() => { if (active) setSharedDetail({ key: sharedDetailKey, value: null }); });
    return () => { active = false; };
  }, [selectedSharedId, sharedDetailKey, network.online, user]);

  useEffect(() => {
    if (!network.online) return;
    const controller = new AbortController();
    let active = true;
    void listBrains({ mine: false, limit: PAGE_SIZE, offset: page * PAGE_SIZE, signal: controller.signal })
      .then(result => {
        if (!active) return;
        if (result.source === "degraded" || !Array.isArray(result.brains) ||
            result.brains.some(brain => brain.isPublic !== true) || typeof result.hasMore !== "boolean") throw new Error("Unverified public library");
        setList({key:listKey,value:{items:result.brains,hasMore:result.hasMore}});
      }).catch(() => { if (active) setList({key:listKey,value:null}); });
    return () => { active = false; controller.abort(); };
  }, [page, listKey, network.online]);

  useEffect(() => {
    if (!selected || !network.online) return;
    const controller = new AbortController();
    let active = true;
    void getBrain(selected, controller.signal).then(result => {
      if (!active) return;
      if (!result?.brain || result.brain.id !== selected || result.brain.isPublic !== true || !Array.isArray(result.nodes)) throw new Error("Unverified public brain");
      setDetail({key:detailKey,value:result});
    }).catch(() => { if (active) setDetail({key:detailKey,value:null}); });
    return () => { active = false; controller.abort(); };
  }, [selected, detailKey, network.online]);

  return <div className="container mx-auto p-6 space-y-6">
    <header className="space-y-2"><h1 className="text-2xl font-bold">Public brain library</h1>
      <p className="text-muted-foreground">Browse brains shared publicly. Your device-only and private brains are not shown here.</p></header>
    {user && <section aria-label="Brains shared with you" className="rounded-xl border bg-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div><h2 className="font-semibold">Shared with me</h2><p className="text-sm text-muted-foreground">Private Brains an owner has explicitly shared with your account.</p></div>
        <Button size="sm" variant="outline" onClick={() => setSharedRefresh(value => value + 1)}>Refresh</Button>
      </div>
      {visibleSharedItems === undefined && <p role="status" className="text-sm text-muted-foreground">Loading shared Brains…</p>}
      {visibleSharedItems === null && <p role="status" className="text-sm text-muted-foreground">Shared Brain access is not available on this server yet. No private Brain has been exposed.</p>}
      {Array.isArray(visibleSharedItems) && visibleSharedItems.length === 0 && <p className="text-sm text-muted-foreground">No Brains have been shared with this account.</p>}
      {Array.isArray(visibleSharedItems) && visibleSharedItems.length > 0 && <ul className="grid gap-3 md:grid-cols-2">
        {visibleSharedItems.map(item => <li key={item.brain.id} className="rounded-lg border p-3 space-y-2">
          <h3 className="font-medium">{item.brain.title}</h3>
          <p className="text-sm text-muted-foreground line-clamp-2">{item.brain.description}</p>
          <p className="text-xs text-muted-foreground">Permission: {item.grant.permission}{item.grant.expiresAt ? ` · Expires ${new Date(item.grant.expiresAt).toLocaleDateString()}` : ""}</p>
          <Button size="sm" variant="outline" onClick={() => { setSharedDetail(null); setSelectedSharedId(item.brain.id); }}>Open shared Brain</Button>
        </li>)}
      </ul>}
      {selectedSharedId && <div className="border-t pt-3 space-y-3">
        <Button size="sm" variant="ghost" onClick={() => { setSelectedSharedId(null); setSharedDetail(null); }}>Close shared Brain</Button>
        {visibleSharedDetail === undefined && <p role="status" className="text-sm text-muted-foreground">Loading approved Brain content…</p>}
        {visibleSharedDetail === null && <p role="alert" className="text-sm text-muted-foreground">This access was revoked, expired or is no longer available.</p>}
        {visibleSharedDetail && <div className="space-y-3">
          <div><h3 className="text-lg font-semibold">{visibleSharedDetail.brain.title}</h3><p className="text-sm text-muted-foreground">{visibleSharedDetail.brain.description}</p><p className="text-xs text-muted-foreground">Shared by the owner · {visibleSharedDetail.access.permission} access</p></div>
          {visibleSharedDetail.nodes.map(node => <article key={node.id} className="rounded-lg border p-3 space-y-1">
            {node.question_text && <p className="font-medium">{node.question_text}</p>}
            {node.result_text && <p className="text-sm">{node.result_text}</p>}
            {node.next_steps && <p className="text-sm text-muted-foreground">{node.next_steps}</p>}
          </article>)}
          <p className="text-xs text-muted-foreground">This first shared view is read-only. Attachments, branch editing and change requests are not exposed until their separate authorization and review paths are released.</p>
        </div>}
      </div>}
    </section>}
    <p role="status" className="text-sm text-muted-foreground">Private and device-only library views remain paused; existing work is retained on this device.</p>
    {!network.online ? <p role="status">Connect to view public brains.</p> : <>
      {visibleList === undefined && <p role="status">Loading public brains…</p>}
      {visibleList === null && <div role="alert"><p>Public brains are unavailable right now.</p><Button variant="outline" onClick={() => setRefresh(n => n + 1)}>Try again</Button></div>}
      {visibleList && <>
        {visibleList.items.length === 0 ? <p>No public brains found on this page.</p> : <ul className="grid gap-3 md:grid-cols-2">
          {visibleList.items.map(brain => <li key={brain.id} className="rounded-xl border bg-card p-4 space-y-2">
            <h2 className="font-semibold">{brain.title}</h2><p className="text-sm text-muted-foreground">{brain.description}</p>
            <Button variant="outline" onClick={() => { setDetail(null); setSelected(brain.id); }}>View public brain</Button>
          </li>)}
        </ul>}
        <div className="flex gap-2"><Button variant="outline" disabled={page === 0} onClick={() => { setSelected(null); setPage(p => p - 1); }}>Previous</Button>
          <Button variant="outline" disabled={!visibleList.hasMore} onClick={() => { setSelected(null); setPage(p => p + 1); }}>Next</Button></div>
      </>}
      {selected && <section aria-label="Public brain details" className="rounded-xl border bg-card p-4 space-y-3">
        <Button variant="ghost" onClick={() => { setSelected(null); setDetail(null); }}>Close details</Button>
        {visibleDetail === undefined && <p role="status">Loading brain…</p>}
        {visibleDetail === null && <p role="alert">This brain is no longer available or could not be loaded.</p>}
        {visibleDetail && <><h2 className="text-xl font-semibold">{visibleDetail.brain.title}</h2>
          <p>{visibleDetail.brain.description}</p><ul className="space-y-2">{visibleDetail.nodes.map(node => <li key={node.id} className="rounded border p-3">
            {node.question_text && <p>{node.question_text}</p>}{node.result_text && <p>{node.result_text}</p>}{node.next_steps && <p>{node.next_steps}</p>}
          </li>)}</ul></>}
      </section>}
    </>}
  </div>;
}
