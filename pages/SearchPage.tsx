import { useState, useRef, useMemo, useEffect } from "react";
import { PersonContext } from "@/components/feed/PersonContext";
import { Search as SearchIcon, Clock, X, BrainCircuit, Users, MessageSquare, ArrowRight, Play, Eye } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { trackEvent } from "@/lib/analytics";
import { collectLocalBrainExport } from "@/lib/brain-local-export";
import { Brain } from "@/lib/types";
import { useLocation, useSearch } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { RuntimeEngine } from "@/components/RuntimeEngine";
import { BrainDrawer } from "@/components/BrainDrawer";
import { useUserSearch, useFollowUser } from "@/hooks/use-discover";
import { safeStorage } from "@/lib/safe-storage";
import { deleteBrainData } from "@/lib/delete-brain";
import { useAuth } from "@/components/auth/AuthContext";
import { useCommunities } from "@/hooks/use-communities";
import { loadLocalSearchRecords, type LocalSearchRecords } from "@/lib/local-search";
import {
  LEGACY_RECENT_SEARCHES_KEY,
  clearRecentSearches,
  loadRecentSearches,
  saveRecentSearches,
} from "@/lib/recent-searches";

const EMPTY_LOCAL_RECORDS: LocalSearchRecords = { brains: [], posts: [] };
const EMPTY_LOCAL_BRAINS: Brain[] = [];
const EMPTY_LOCAL_POSTS: LocalSearchRecords["posts"] = [];

export function SearchPage() {
  const search = useSearch();
  const routeQuery = useMemo(() => {
    try { return new URLSearchParams(search).get("q") ?? ""; }
    catch { return ""; }
  }, [search]);
  // `?tab=people` opens the People tab on arrival (Discover rail "Find people").
  // Unknown values fall back to the default All tab.
  const routeTab = useMemo(() => {
    try {
      const value = new URLSearchParams(search).get("tab");
      return value === "people" || value === "brains" || value === "circles" || value === "posts" || value === "skills"
        ? value
        : null;
    } catch { return null; }
  }, [search]);
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;

  // Draft values are scoped to the current URL. Navigation to a new query
  // becomes authoritative without a synchronous state update in an effect.
  const [queryDraft, setQueryDraft] = useState<{ search: string; value: string } | null>(null);
  const query = queryDraft?.search === search ? queryDraft.value : routeQuery;
  const setQuery = (value: string) => setQueryDraft({ search, value });
  const [recentState, setRecentState] = useState<{ ownerId: string | null; values: string[] }>(() => ({
    ownerId,
    values: loadRecentSearches(ownerId),
  }));
  const recentSearches = recentState.ownerId === ownerId ? recentState.values : [];
  const setRecentSearches = (values: string[]) => {
    const normalized = saveRecentSearches(ownerId, values);
    setRecentState({ ownerId, values: normalized });
  };
  useEffect(() => {
    safeStorage.removeItem(LEGACY_RECENT_SEARCHES_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- account transition loads the new owner's isolated recents
    setRecentState({ ownerId, values: loadRecentSearches(ownerId) });
  }, [ownerId]);
  const [activeTab, setActiveTab] = useState(routeTab ?? "all");
  // A navigation that changes `?tab=` becomes authoritative for the tab.
  const [tabDraft, setTabDraft] = useState<{ tab: string | null; value: string } | null>(null);
  const activeSearchTab = tabDraft?.tab === routeTab ? tabDraft.value : (routeTab ?? activeTab);
  const selectTab = (value: string) => {
    setTabDraft({ tab: routeTab, value });
    setActiveTab(value);
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { communities, isLoading: circlesLoading } = useCommunities();

  // Search only the active account's explicitly owned on-device records.
  // Tag each result with its owner so a late read cannot cross an account switch.
  const [localSearch, setLocalSearch] = useState<{
    ownerId: string | null;
    records: LocalSearchRecords;
    failed: boolean;
  }>({ ownerId: null, records: EMPTY_LOCAL_RECORDS, failed: false });
  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    loadLocalSearchRecords(ownerId)
      .then((records) => {
        if (!cancelled) setLocalSearch({ ownerId, records, failed: false });
      })
      .catch(() => {
        if (!cancelled) setLocalSearch({ ownerId, records: EMPTY_LOCAL_RECORDS, failed: true });
      });
    return () => { cancelled = true; };
  }, [ownerId]);
  const localSearchReady = Boolean(ownerId) && localSearch.ownerId === ownerId;
  const brains = localSearchReady ? localSearch.records.brains : EMPTY_LOCAL_BRAINS;
  const posts = localSearchReady ? localSearch.records.posts : EMPTY_LOCAL_POSTS;
  const localSearchFailed = localSearchReady && localSearch.failed;
  const localSearchPending = Boolean(ownerId) && !localSearchReady;

  // Phase 4 — server-side user search (3+ characters, debounced by the hook).
  const peopleSearchTerm = query.trim().replace(/^@+/, "");
  const userSearch = useUserSearch(peopleSearchTerm);
  const followUser = useFollowUser();
  const handleFollow = (userId: string) => {
    if (!followUser.isFeatureEnabled || followUser.isPending) return;
    followUser.mutate(userId, {
      onError: (error) => {
        toast({
          title: "Follow not saved",
          description: error instanceof Error ? error.message : "Could not follow this account.",
          variant: "destructive",
        });
      },
    });
  };

  // Runtime engine / Drawer modal state
  const [engineBrain, setEngineBrain] = useState<Brain | null>(null);
  const [isEngineOpen, setIsEngineOpen] = useState(false);
  const [drawerBrain, setDrawerBrain] = useState<Brain | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  // Modal selections are component state, so derive them from the current
  // owner's loaded records. A previous account's selected Brain must not stay
  // visible (or be shared from the runtime) while the new account loads.
  const visibleEngineBrain = engineBrain ? brains.find((brain) => brain.id === engineBrain.id) ?? null : null;
  const visibleDrawerBrain = drawerBrain ? brains.find((brain) => brain.id === drawerBrain.id) ?? null : null;
  
  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return;
    
    const updated = [trimmedQuery, ...recentSearches.filter(s => s !== trimmedQuery)].slice(0, 10);
    setRecentSearches(updated);
    void trackEvent("search_submitted", {
      query: trimmedQuery,
      queryLength: trimmedQuery.length,
    });
  };

  const removeRecent = (search: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = recentSearches.filter(s => s !== search);
    setRecentSearches(updated);
  };

  const handleRecentClick = (search: string) => {
    setQuery(search);
    const updated = [search, ...recentSearches.filter(s => s !== search)].slice(0, 10);
    setRecentSearches(updated);
    void trackEvent("search_recent_selected", {
      query: search,
      queryLength: search.length,
    });
    inputRef.current?.focus();
  };

  const exportBrain = (b: Brain) => {
    if (!ownerId) {
      toast({ title: "Sign in first", description: "A local Brain export requires an account owner.", variant: "destructive" });
      return;
    }
    if (!window.confirm("Export this account's local Brain? Cloud data and unowned legacy records are excluded.")) return;
    collectLocalBrainExport(b.id, ownerId).then(exportObj => {
      const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(b.title || "brain").replace(/\s+/g, '-').toLowerCase()}-export.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }).catch(() => {
      toast({ title: "Export failed", description: "Could not read brain data.", variant: "destructive" });
    });
  };

  const deleteBrain = async (brainId: string) => {
    if (!ownerId) throw new Error("Sign in or continue as a guest before deleting a Brain.");
    const result = await deleteBrainData(brainId, ownerId);
    setLocalSearch(prev => prev.ownerId === ownerId
      ? { ...prev, records: { ...prev.records, brains: prev.records.brains.filter((brain) => brain.id !== brainId) } }
      : prev);
    return result;
  };

  // Filtered collections
  const rawQuery = query.trim().toLowerCase();
  const q = rawQuery.replace(/^[@#]+/, "");

  const matchingCircles = useMemo(() => {
    if (!q) return [];
    return communities.filter(circle =>
      circle.name.toLowerCase().includes(q) ||
      circle.description.toLowerCase().includes(q) ||
      (circle.category && circle.category.toLowerCase().includes(q)) ||
      (circle.tags && circle.tags.some(t => t.toLowerCase().replace(/^#+/, "").includes(q)))
    );
  }, [communities, q]);

  const matchingBrains = useMemo(() => {
    if (!q) return [];
    return brains.filter(b => 
      b.title.toLowerCase().includes(q) || 
      b.description.toLowerCase().includes(q) || 
      b.category.toLowerCase().includes(q) ||
      (b.tags && b.tags.some(t => t.toLowerCase().replace(/^#+/, "").includes(q)))
    );
  }, [brains, q]);

  const matchingPosts = useMemo(() => {
    if (!q) return [];
    return posts.filter(p => 
      p.content.toLowerCase().includes(q) || 
      (p.title && p.title.toLowerCase().includes(q)) ||
      (p.questionDetails && p.questionDetails.toLowerCase().includes(q)) ||
      (p.answeredQuestionTitle && p.answeredQuestionTitle.toLowerCase().includes(q)) ||
      (p.communityName && p.communityName.toLowerCase().includes(q)) ||
      (p.authorName && p.authorName.toLowerCase().includes(q)) ||
      (p.tags && p.tags.some(t => t.toLowerCase().replace(/^#+/, "").includes(q))) ||
      (p.mentions &&
        p.mentions.some(
          m =>
            m.username.toLowerCase().includes(q) ||
            m.displayName.toLowerCase().includes(q),
        ))
    );
  }, [posts, q]);

  const suggestedTags = useMemo(() => {
    const counts = new Map<string, number>();
    const add = (raw?: string | null) => {
      const clean = (raw ?? "").trim().replace(/^#+/, "");
      if (!clean || clean.toLowerCase() === "general") return;
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    };
    for (const b of brains) {
      add(b.category);
      b.tags?.forEach(add);
    }
    for (const p of posts) {
      p.tags?.forEach(add);
      add(p.communityName);
    }
    for (const c of communities) {
      add(c.category);
      c.tags?.forEach(add);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([tag]) => tag);
  }, [brains, posts, communities]);

  const peopleQueryReady = peopleSearchTerm.length >= 3;
  const matchingPeople = peopleQueryReady && Array.isArray(userSearch.data) ? userSearch.data : [];
  const totalResults = matchingCircles.length + matchingBrains.length + matchingPosts.length + matchingPeople.length;
  const isLoading = circlesLoading || userSearch.isLoading || localSearchPending;

  return (
    <div className="max-w-3xl mx-auto p-4 sm:p-6 min-h-screen">
      <div className="sticky top-0 z-10 pt-2 pb-4 bg-background/90 backdrop-blur-xl">
        <form onSubmit={handleSearch} className="relative">
          <SearchIcon className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
          <Input 
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search brains, Circles, people, and posts"
            placeholder="Search brains, Circles, people…" 
            className="w-full pl-12 pr-12 py-6 text-base rounded-full bg-muted/30 border border-border/40 focus-visible:ring-1 focus-visible:ring-primary/50 focus-visible:border-primary focus-visible:bg-background transition-all"
          />
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(""); inputRef.current?.focus(); }}
              className="absolute right-4 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-muted-foreground/20 hover:bg-muted-foreground/30 flex items-center justify-center transition-colors cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5 text-muted-foreground" />
            </button>
          )}
        </form>
      </div>

      <p role="status" className="mt-2 text-sm text-muted-foreground">Brains and posts are searched on this device and only for the active account. Shared skill search remains paused.</p>
      {localSearchFailed && <p role="alert" className="mt-2 text-sm text-destructive">Your local search data could not be read. Retry by reopening Search.</p>}

      {!query ? (
        <div className="mt-4">
          {routeTab === "people" && (
            <div className="mb-6 rounded-2xl border border-border/40 bg-card/40 p-5">
              <h2 className="text-base font-bold text-foreground flex items-center gap-2">
                <Users className="w-4 h-4 text-primary" aria-hidden /> Find people
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Type at least 3 characters to search public profiles that opted into discovery.
                Following stays paused until its release gates open.
              </p>
            </div>
          )}
          {suggestedTags.length > 0 && (
            <div className="mb-5">
              <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
                Tags from your Brains, Circles &amp; Posts
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {suggestedTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => handleRecentClick(tag)}
                    className="inline-flex items-center rounded-full border border-border/50 bg-muted/40 hover:bg-muted px-3 py-1 text-xs font-medium text-foreground transition-colors"
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Recent Searches</h2>
            {recentSearches.length > 0 && (
              <Button 
                variant="ghost" 
                size="sm" 
                className="text-xs text-muted-foreground hover:text-foreground h-7"
                onClick={() => {
                  clearRecentSearches(ownerId);
                  setRecentState({ ownerId, values: [] });
                }}
              >
                Clear all
              </Button>
            )}
          </div>
          
          <ScrollArea className="h-[calc(100vh-220px)]">
            {recentSearches.length === 0 ? (
              <p className="text-center text-muted-foreground py-8 text-sm">No recent searches</p>
            ) : (
              <ul className="space-y-1">
                {recentSearches.map(search => (
                  <li key={search} className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      className="flex-1 justify-start h-12 px-4 text-sm font-normal group rounded-xl"
                      onClick={() => handleRecentClick(search)}
                      aria-label={`Search again for ${search}`}
                    >
                      <Clock className="w-4 h-4 mr-3 text-muted-foreground group-hover:text-primary transition-colors" aria-hidden />
                      <span className="flex-1 text-left truncate">{search}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                      onClick={(e) => removeRecent(search, e)}
                      aria-label={`Remove ${search} from recent searches`}
                    >
                      <X className="w-3.5 h-3.5" aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </ScrollArea>
        </div>
      ) : (
        <Tabs value={activeSearchTab} onValueChange={selectTab} className="mt-2">
          <TabsList aria-label="Search result type" className="w-full justify-start border-b border-border/40 rounded-none bg-transparent h-12 p-0 overflow-x-auto flex-nowrap scrollbar-none">
            <TabsTrigger value="all" className="rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold data-[state=active]:border-b-[3px] data-[state=active]:border-primary h-full px-5 text-sm text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              All ({totalResults})
            </TabsTrigger>
            <TabsTrigger value="brains" className="rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold data-[state=active]:border-b-[3px] data-[state=active]:border-primary h-full px-5 text-sm text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              Brains ({matchingBrains.length})
            </TabsTrigger>
            <TabsTrigger value="circles" className="rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold data-[state=active]:border-b-[3px] data-[state=active]:border-primary h-full px-5 text-sm text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              Circles ({matchingCircles.length})
            </TabsTrigger>
            <TabsTrigger value="posts" className="rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold data-[state=active]:border-b-[3px] data-[state=active]:border-primary h-full px-5 text-sm text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              Posts ({matchingPosts.length})
            </TabsTrigger>
            <TabsTrigger value="people" className="rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold data-[state=active]:border-b-[3px] data-[state=active]:border-primary h-full px-5 text-sm text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              People ({matchingPeople.length})
            </TabsTrigger>
            {/* Part 2 Task 6: Skills tab — searches the skill store (local IDB + server API) */}
            <TabsTrigger value="skills" className="rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold data-[state=active]:border-b-[3px] data-[state=active]:border-primary h-full px-5 text-sm text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              Skills (paused)
            </TabsTrigger>
          </TabsList>

          <div className="py-4 space-y-6">
              {/* TOP / ALL VIEW */}
              <TabsContent value="all" className="space-y-6 mt-0">
                {totalResults === 0 && !isLoading && !userSearch.isError && (
                  <div className="py-16 text-center">
                    <SearchIcon className="w-12 h-12 mx-auto text-muted-foreground mb-4 opacity-30" />
                    <h3 className="text-lg font-bold mb-1">No results found for "{query}"</h3>
                    <p className="text-sm text-muted-foreground">Try searching with a different term or keyword.</p>
                  </div>
                )}
                {/* Matching Brains Section */}
                {matchingBrains.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                        <BrainCircuit className="w-3.5 h-3.5 text-primary" /> Brains ({matchingBrains.length})
                      </h3>
                      {matchingBrains.length > 3 && (
                        <Button variant="link" size="sm" onClick={() => selectTab("brains")} className="text-xs text-primary p-0 h-auto">
                          View all
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {matchingBrains.slice(0, 4).map(brain => (
                        <div 
                          key={brain.id}
                          className="bg-card/40 border border-border/40 hover:border-border/80 rounded-2xl p-4 transition-all hover:bg-muted/20 flex flex-col justify-between group"
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2 mb-2">
                              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                                {brain.category}
                              </span>
                              <span className="text-[11px] text-muted-foreground font-mono">
                                v{brain.version}
                              </span>
                            </div>
                            <h4 className="text-base font-bold text-foreground group-hover:text-primary transition-colors line-clamp-1">
                              {brain.title}
                            </h4>
                            <p className="text-xs text-muted-foreground line-clamp-2 mt-1">
                              {brain.description}
                            </p>
                            {brain.tags && brain.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-2">
                                {brain.tags.slice(0, 3).map((tag) => (
                                  <button
                                    key={tag}
                                    type="button"
                                    onClick={() => setQuery(tag)}
                                    className="rounded-full bg-muted/60 hover:bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
                                  >
                                    #{tag}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-4 pt-3 border-t border-border/40">
                            <Button 
                              size="sm" 
                              variant="default"
                              className="flex-1 h-7 text-xs font-semibold rounded-full gap-1"
                              onClick={() => {
                                setEngineBrain(brain);
                                setIsEngineOpen(true);
                              }}
                            >
                              <Play className="w-3 h-3 fill-current" /> Run Brain
                            </Button>
                            <Button 
                              size="sm" 
                              variant="outline"
                              className="h-7 text-xs font-semibold rounded-full gap-1 border-border/60"
                              onClick={() => {
                                setDrawerBrain(brain);
                                setIsDrawerOpen(true);
                              }}
                            >
                              <Eye className="w-3 h-3" /> Inspect
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Matching Circles Section */}
                {matchingCircles.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-primary" /> Circles ({matchingCircles.length})
                      </h3>
                      <Button variant="link" size="sm" onClick={() => selectTab("circles")} className="text-xs text-primary p-0 h-auto">
                        View all
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {matchingCircles.slice(0, 6).map(circle => (
                        <button
                          key={circle.id}
                          onClick={() => setLocation(`/community?q=${encodeURIComponent(circle.name)}`)}
                          className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-muted/30 border border-border/40 hover:border-primary/40 hover:bg-muted/60 transition-all text-sm font-semibold cursor-pointer group active:scale-95"
                        >
                          <Users className="w-4 h-4 text-primary group-hover:scale-110 transition-transform" />
                          <span>{circle.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Matching Posts Section */}
                {matchingPosts.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                        <MessageSquare className="w-3.5 h-3.5 text-primary" /> Posts ({matchingPosts.length})
                      </h3>
                      {matchingPosts.length > 3 && (
                        <Button variant="link" size="sm" onClick={() => selectTab("posts")} className="text-xs text-primary p-0 h-auto">
                          View all
                        </Button>
                      )}
                    </div>
                    <div className="space-y-2.5">
                      {matchingPosts.slice(0, 3).map(post => (
                        <button
                          type="button"
                          key={post.id}
                          onClick={() => setLocation(`/?postId=${post.id}`)}
                          className="w-full text-left p-4 rounded-2xl bg-card/40 border border-border/40 hover:border-border/80 hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-all cursor-pointer space-y-2"
                        >
                          <div className="flex items-center gap-2">
                            <Avatar className="w-6 h-6">
                              <AvatarFallback className="text-[10px] bg-muted font-bold">
                                {post.authorName?.slice(0, 2).toUpperCase() || "U"}
                              </AvatarFallback>
                            </Avatar>
                            <span className="text-xs font-bold text-foreground">{post.authorName || "Anonymous"}</span>
                            <span className="text-xs text-muted-foreground">·</span>
                            <span className="text-xs text-muted-foreground">{new Date(post.createdAt).toLocaleDateString()}</span>
                          </div>
                          <p className="text-sm text-foreground/90 line-clamp-2">
                            {post.content}
                          </p>
                          <div className="flex items-center flex-wrap gap-2 text-xs text-muted-foreground pt-1">
                            <span>💬 {post.commentCount || 0}</span>
                            {post.type && <span className="uppercase text-[10px] bg-muted px-1.5 py-0.5 rounded font-mono">{post.type}</span>}
                            {post.mentions?.slice(0, 2).map((m) => (
                              <span key={m.username} className="text-[11px] font-medium text-primary">
                                @{m.username}
                              </span>
                            ))}
                            {post.tags?.slice(0, 3).map((tag) => (
                              <span key={tag} className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                #{tag}
                              </span>
                            ))}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {matchingPeople.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-primary" /> People ({matchingPeople.length})
                      </h3>
                      <Button variant="link" size="sm" onClick={() => setActiveTab("people")} className="text-xs text-primary p-0 h-auto">
                        View all
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {matchingPeople.slice(0, 4).map((person) => (
                        <div key={person.id} className="flex items-center gap-3 min-w-0 p-3 rounded-2xl bg-card/40 border border-border/40">
                          <Avatar className="w-9 h-9 shrink-0">
                            <AvatarImage src={person.avatarUrl ?? undefined} alt={person.displayName} />
                            <AvatarFallback className="text-xs bg-primary/10 text-primary font-bold">
                              {(person.displayName || "?").slice(0, 2).toUpperCase()}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold truncate">{person.displayName}</p>
                            <p className="text-xs text-muted-foreground truncate">@{person.username}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              </TabsContent>

              {/* BRAINS TAB */}
              <TabsContent value="brains" className="space-y-4 mt-0">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {matchingBrains.map(brain => (
                    <div 
                      key={brain.id}
                      className="bg-card/40 border border-border/40 hover:border-border/80 rounded-2xl p-4 transition-all hover:bg-muted/20 flex flex-col justify-between group"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                            {brain.category}
                          </span>
                          <span className="text-[11px] text-muted-foreground font-mono">
                            v{brain.version}
                          </span>
                        </div>
                        <h4 className="text-base font-bold text-foreground group-hover:text-primary transition-colors">
                          {brain.title}
                        </h4>
                        <p className="text-xs text-muted-foreground line-clamp-3 mt-1.5">
                          {brain.description}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 mt-4 pt-3 border-t border-border/40">
                        <Button 
                          size="sm" 
                          variant="default"
                          className="flex-1 h-8 text-xs font-semibold rounded-full gap-1"
                          onClick={() => {
                            setEngineBrain(brain);
                            setIsEngineOpen(true);
                          }}
                        >
                          <Play className="w-3 h-3 fill-current" /> Run Brain
                        </Button>
                        <Button 
                          size="sm" 
                          variant="outline"
                          className="h-8 text-xs font-semibold rounded-full gap-1 border-border/60"
                          onClick={() => {
                            setDrawerBrain(brain);
                            setIsDrawerOpen(true);
                          }}
                        >
                          <Eye className="w-3 h-3" /> Inspect
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </TabsContent>

              {/* CIRCLES TAB */}
              <TabsContent value="circles" className="space-y-3 mt-0">
                {matchingCircles.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">No matching Circles found.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {matchingCircles.map(circle => (
                      <button
                        type="button"
                        key={circle.id}
                        onClick={() => setLocation(`/community?q=${encodeURIComponent(circle.name)}`)}
                        className="text-left p-4 rounded-2xl bg-card/40 border border-border/40 hover:border-primary/40 hover:bg-muted/20 transition-all cursor-pointer space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <h4 className="text-base font-bold text-foreground flex items-center gap-1.5">
                            <Users className="w-4 h-4 text-primary" /> {circle.name}
                          </h4>
                          <ArrowRight className="w-4 h-4 text-muted-foreground" />
                        </div>
                        <p className="text-xs text-muted-foreground line-clamp-2">{circle.description}</p>
                      </button>
                    ))}
                  </div>
                )}
              </TabsContent>

              {/* POSTS TAB */}
              <TabsContent value="posts" className="space-y-3 mt-0">
                {matchingPosts.map(post => (
                  <button
                    type="button"
                    key={post.id}
                    onClick={() => setLocation(`/?postId=${post.id}`)}
                    className="w-full text-left p-4 rounded-2xl bg-card/40 border border-border/40 hover:border-border/80 hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-all cursor-pointer space-y-2.5"
                  >
                    <div className="flex items-center gap-2">
                      <Avatar className="w-7 h-7">
                        <AvatarFallback className="text-xs bg-muted font-bold">
                          {post.authorName?.slice(0, 2).toUpperCase() || "U"}
                        </AvatarFallback>
                      </Avatar>
                      <span className="text-sm font-bold text-foreground">{post.authorName || "Anonymous"}</span>
                      <span className="text-xs text-muted-foreground">·</span>
                      <span className="text-xs text-muted-foreground">{new Date(post.createdAt).toLocaleDateString()}</span>
                    </div>
                    <p className="text-sm text-foreground/90 whitespace-pre-wrap">
                      {post.content}
                    </p>
                    <div className="flex items-center gap-4 text-xs text-muted-foreground pt-1">
                      <span>💬 {post.commentCount || 0} Comments</span>
                      {post.type && <span className="uppercase text-[10px] bg-muted px-2 py-0.5 rounded font-mono">{post.type}</span>}
                    </div>
                  </button>
                ))}
              </TabsContent>

              {/* PEOPLE TAB */}
              <TabsContent value="people" className="space-y-3 mt-0">
                {!peopleQueryReady ? (
                  <p role="status" className="py-8 text-center text-sm text-muted-foreground">
                    Type at least 3 characters to search people.
                  </p>
                ) : matchingPeople.length > 0 ? (
                  <div className="mb-3">
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                      People ({matchingPeople.length})
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {matchingPeople.map((person) => (
                        <div key={person.id} className="flex items-center justify-between p-4 rounded-2xl bg-card/40 border border-border/40 hover:border-border/80 hover:bg-muted/20 transition-all">
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <Avatar className="w-10 h-10">
                              <AvatarImage src={person.avatarUrl ?? undefined} alt={person.displayName} />
                              <AvatarFallback className="text-sm bg-primary/10 text-primary font-bold">
                                {(person.displayName || "?").slice(0, 2).toUpperCase()}
                              </AvatarFallback>
                            </Avatar>
                            <div className="truncate">
                              <h4 className="text-sm font-bold text-foreground truncate">{person.displayName}</h4>
                              <p className="text-xs text-muted-foreground truncate">@{person.username}</p>
                              <p className="text-[11px] text-muted-foreground">
                                {person.followerCount === 1 ? "1 follower" : `${person.followerCount} followers`}
                              </p>
                              <PersonContext userId={person.id} />
                            </div>
                          </div>
                          {followUser.isFeatureEnabled ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8 text-xs rounded-full border-border/60 ml-2"
                              disabled={followUser.isPending}
                              aria-label={`Follow ${person.displayName}`}
                              onClick={() => handleFollow(person.id)}
                            >
                              {followUser.isPending && followUser.variables === person.id ? "Following…" : "Follow"}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8 text-xs rounded-full border-border/60 ml-2"
                              disabled
                              title="Following is paused until its release gates open"
                            >
                              Follow paused
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : userSearch.isError ? (
                  <p role="status" className="py-8 text-center text-sm text-destructive">
                    People search is temporarily unavailable. Check your connection and try again.
                  </p>
                ) : !userSearch.isLoading ? (
                  <div className="text-center py-8 text-sm text-muted-foreground">
                    No people found matching "{query}". Only accounts that opted into discoverability appear here.
                  </div>
                ) : null}
              </TabsContent>

              <TabsContent value="skills" className="space-y-3 mt-0">
                <p role="status" className="py-8 text-center text-sm text-muted-foreground">
                  Skill search is paused until account ownership and public visibility can be verified.
                </p>
              </TabsContent>
          </div>
        </Tabs>
      )}

      {/* Runtime Engine Modal for running matching brains directly from search */}
      {visibleEngineBrain && (
        <RuntimeEngine 
          brain={visibleEngineBrain}
          isOpen={isEngineOpen}
          onClose={() => setIsEngineOpen(false)}
        />
      )}

      {/* Brain Drawer for inspecting nodes/structure */}
      {visibleDrawerBrain && (
        <BrainDrawer 
          brain={visibleDrawerBrain}
          isOpen={isDrawerOpen}
          onClose={() => setIsDrawerOpen(false)}
          onLaunch={(b) => {
            setIsDrawerOpen(false);
            setEngineBrain(b);
            setIsEngineOpen(true);
          }}
          onDelete={deleteBrain}
          onExport={exportBrain}
        />
      )}
    </div>
  );
}
