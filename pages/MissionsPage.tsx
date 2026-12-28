import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useAppNavigation } from "@/components/layout/navigation-context";
import { useMissions } from "@/hooks/use-missions";
import { useHabits } from "@/hooks/use-habits";
import { computeCategoryStats, computeCompletionRate } from "@/lib/mission-stats";
import { formatLocalDate, parseLocalDateInput } from "@/lib/local-date";
import { useDatabase } from "@/hooks/use-database";
import { useMyPosts } from "@/hooks/use-my-posts";
import { MilestoneResources } from "@/components/pathway/MilestoneResources";
import { safeMissionLinkUrl } from "@/lib/mission-link";
import { MissionCategory, MissionAttachment } from "@/lib/types";
import { format } from "date-fns";
import {
  Rocket, Plus, Calendar, Target, CheckCircle2, X, Edit, Trash, PlusCircle, ArrowLeft, Sparkles, BrainCircuit, Link as LinkIcon, RefreshCw
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { useAuth } from "@/components/auth/AuthContext";
import { loadPersonalityTest, AppUser } from "@/lib/user-data";
import { triggerHaptic } from "@/lib/device";

const CATEGORY_COLORS: Record<MissionCategory, string> = {
  Financial: "bg-emerald-500/10 text-emerald-700 border-emerald-500/20",
  Health: "bg-rose-500/10 text-rose-700 border-rose-500/20",
  Learning: "bg-blue-500/10 text-blue-700 border-blue-500/20",
  Business: "bg-violet-500/10 text-violet-700 border-violet-500/20",
  Creativity: "bg-fuchsia-500/10 text-fuchsia-700 border-fuchsia-500/20",
  Discipline: "bg-amber-500/10 text-amber-700 border-amber-500/20",
  Relationships: "bg-pink-500/10 text-pink-700 border-pink-500/20",
  Other: "bg-muted text-muted-foreground border-border",
};


// Loads personality recommendations instantly with local IDB cache fallback.
async function fetchPersonalityRecommendation(user: AppUser): Promise<string | null> {
  const data = await loadPersonalityTest(user);
  if (!data || !data.isCompleted || !data.answers) return null;
  const { o1, o2r, c1, c2r } = data.answers;
  if (
    typeof o1 !== "number" || typeof o2r !== "number" ||
    typeof c1 !== "number" || typeof c2r !== "number"
  ) {
    return null;
  }
  const openness = o1 + (6 - o2r);
  const conscientiousness = c1 + (6 - c2r);
  if (openness > conscientiousness && openness >= 8) return "Creativity";
  if (conscientiousness >= 8) return "Discipline";
  return "Learning";
}

export function MissionsPage() {
  const [, setLocation] = useLocation();
  const navigate = useAppNavigation();
  const { user } = useAuth();
  const { missions, milestones, isLoading, createMission, updateMission, completeMission, deleteMission, toggleMilestone, updateMilestone, resetDailyMissions, refresh } = useMissions();
  // Daily Actions tab renders the user's REAL habits (created via mission
  // milestones), with a working completion toggle — replaces the old
  // hardcoded demo row whose "Complete" button did nothing.
  const { habits, markCompletedToday } = useHabits();
  const today = formatLocalDate();
  // Accountability tab stats are computed from real data (lib/mission-stats.ts,
  // unit-tested) — replaces the old fabricated "12 day streak / 94%" numbers.
  const completedMilestones = milestones.filter((m) => m.completed).length;
  const completionRate = computeCompletionRate(milestones);
  // Progression Tracker bars use real per-category average mission progress
  // (mission.progress is maintained by milestone toggles).
  const categoryStats = computeCategoryStats(missions);
  const { brains } = useDatabase();
  const { posts: myPosts } = useMyPosts(user?.uid ?? user?.id ?? null);
  const [filter, setFilter] = useState("all");
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(null);
  const [isNewOpen, setIsNewOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [recommendedCategory, setRecommendedCategory] = useState<string | null>(null);
  const [expandedMilestoneId, setExpandedMilestoneId] = useState<string | null>(null);
  const [milestoneNotes, setMilestoneNotes] = useState<Record<string, string>>({});
  const { toast } = useToast();

  // ── Task 2: new mission form fields ──────────────────────────────
  const [repeatsDaily, setRepeatsDaily] = useState(false);
  // Attachment: either "brain" or "link" (mutually exclusive).
  const [attachmentType, setAttachmentType] = useState<"brain" | "link">("brain");
  const [attachedBrainId, setAttachedBrainId] = useState<string>("");
  const [attachedLinkUrl, setAttachedLinkUrl] = useState<string>("");
  const [attachedLinkLabel, setAttachedLinkLabel] = useState<string>("");

  // Reset daily-repeat missions on mount.
  useEffect(() => {
    void resetDailyMissions();
  }, [resetDailyMissions]);

  // Keep the milestone-note editor in sync with persisted notes without causing
  // redundant state objects when nothing new was added.
  useEffect(() => {
    const notesByMilestone: Record<string, string> = {};
    for (const m of milestones) {
      if (m.notes) notesByMilestone[m.id] = m.notes;
    }
    const keys = Object.keys(notesByMilestone);
    if (keys.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate sync of persisted milestone notes → local editor state, preserving unsaved local edits via the prev-merge; refactoring to derived state would drop unsaved edits.
    setMilestoneNotes((prev) => {
      const hasNew = keys.some((key) => prev[key] === undefined);
      if (!hasNew) return prev;
      return { ...notesByMilestone, ...prev };
    });
  }, [milestones]);

  const handleSaveMilestoneNotes = async (milestoneId: string) => {
    triggerHaptic("selection");
    try {
      await updateMilestone(milestoneId, { notes: milestoneNotes[milestoneId] || "" });
      toast({ title: "Notes saved", description: "Your milestone notes have been saved." });
    } catch (error) {
      toast({ title: "Couldn't save notes", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    }
  };

  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    fetchPersonalityRecommendation(user)
      .then((category) => {
        if (!cancelled && category) setRecommendedCategory(category);
      })
      .catch((e: unknown) => {
        console.error("Failed to load personality test data", e);
        toast({ title: "Error", description: "Failed to load personality recommendations.", variant: "destructive" });
      });
    return () => {
      cancelled = true;
    };
  }, [user, toast]);

  // New Mission Form State
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<MissionCategory>("Learning");
  const [targetDate, setTargetDate] = useState("");
  const [newMilestones, setNewMilestones] = useState<string[]>([""]);
  const [isCreating, setIsCreating] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);
  const submittingCreateRef = useRef(false);
  const submittingEditRef = useRef(false);
  const submittingDeleteRef = useRef(false);
  const submittingCompleteRef = useRef(false);

  const resetForm = () => {
    setTitle("");
    setDescription("");
    setCategory("Learning");
    setTargetDate("");
    setNewMilestones([""]);
    setRepeatsDaily(false);
    setAttachmentType("brain");
    setAttachedBrainId("");
    setAttachedLinkUrl("");
    setAttachedLinkLabel("");
  };

  const handleNewOpenChange = (open: boolean) => {
    resetForm();
    setIsNewOpen(open);
  };

  const handleEditOpenChange = (open: boolean) => {
    if (!open) {
      resetForm();
    }
    setIsEditOpen(open);
  };

  const filteredMissions = missions.filter(m => {
    if (filter === "active") return m.status === "active";
    if (filter === "completed") return m.status === "completed";
    if (filter === "paused") return m.status === "paused";
    return true;
  });

  const selectedMission = missions.find(m => m.id === selectedMissionId);
  const selectedMilestones = milestones.filter(m => m.missionId === selectedMissionId).sort((a, b) => a.order - b.order);

  const handleCreate = async () => {
    if (!title.trim() || submittingCreateRef.current) return;
    submittingCreateRef.current = true;
    setIsCreating(true);
    const validMilestones = newMilestones.filter(m => m.trim() !== "");
    try {
      await createMission({
        title,
        description,
        category,
        status: "active",
        targetDate: parseLocalDateInput(targetDate),
        xpReward: 0,
        milestones: validMilestones,
        repeatsDaily,
        attachment: buildAttachment(),
      });
      setIsNewOpen(false);
      resetForm();
    } catch (error) {
      toast({ title: "Couldn't create mission", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      submittingCreateRef.current = false;
      setIsCreating(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!selectedMissionId || submittingDeleteRef.current) return;
    submittingDeleteRef.current = true;
    setIsDeleting(true);
    try {
      await deleteMission(selectedMissionId);
      setSelectedMissionId(null);
      refresh();
    } catch (error) {
      toast({ title: "Couldn't delete mission", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      submittingDeleteRef.current = false;
      setIsDeleting(false);
    }
  };

  const handleEditSave = async () => {
    if (!selectedMissionId || !title.trim() || submittingEditRef.current) return;
    submittingEditRef.current = true;
    setIsSavingEdit(true);
    try {
      await updateMission(selectedMissionId, {
        title,
        description,
        category,
        targetDate: parseLocalDateInput(targetDate),
        repeatsDaily,
        attachment: buildAttachment(),
      });
      setIsEditOpen(false);
      resetForm();
    } catch (error) {
      toast({ title: "Couldn't save edits", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      submittingEditRef.current = false;
      setIsSavingEdit(false);
    }
  };

  /** Builds the attachment object from the current form state. Returns undefined if nothing is attached. */
  const buildAttachment = (): MissionAttachment | undefined => {
    if (attachmentType === "brain") {
      if (!attachedBrainId) return undefined;
      const brain = brains.find(b => b.id === attachedBrainId);
      return { type: "brain", brainId: attachedBrainId, brainTitle: brain?.title };
    } else {
      const rawUrl = attachedLinkUrl.trim();
      if (!rawUrl) return undefined;
      const safeHref = safeMissionLinkUrl(rawUrl);
      if (!safeHref) {
        throw new Error("Enter a valid http:// or https:// URL for the attached link.");
      }
      return { type: "link", url: safeHref, label: attachedLinkLabel.trim() || safeHref };
    }
  };



  const openEdit = () => {
    if (!selectedMission) return;
    setTitle(selectedMission.title);
    setDescription(selectedMission.description);
    setCategory(selectedMission.category);
    setTargetDate(selectedMission.targetDate ? format(selectedMission.targetDate, "yyyy-MM-dd") : "");
    setRepeatsDaily(selectedMission.repeatsDaily ?? false);
    const att = selectedMission.attachment;
    if (att) {
      setAttachmentType(att.type);
      if (att.type === "brain") {
        setAttachedBrainId(att.brainId ?? "");
        setAttachedLinkUrl("");
        setAttachedLinkLabel("");
      } else {
        setAttachedBrainId("");
        setAttachedLinkUrl(att.url ?? "");
        setAttachedLinkLabel(att.label ?? "");
      }
    } else {
      setAttachmentType("brain");
      setAttachedBrainId("");
      setAttachedLinkUrl("");
      setAttachedLinkLabel("");
    }
    setIsEditOpen(true);
  };

  if (isLoading) {
    return <div className="p-8 flex justify-center text-muted-foreground">Loading missions...</div>;
  }

  const allMilestonesDone = selectedMilestones.length > 0 && selectedMilestones.every(m => m.completed);

  return (
    <div className="flex flex-col h-full md:h-screen md:overflow-hidden bg-background">
      {/* Top Bar */}
      <header className="flex-none p-4 md:px-8 border-b border-border/50 bg-card flex items-center justify-between z-10">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[16px] bg-primary/20 flex items-center justify-center text-primary">
            <Rocket className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-bold text-xl leading-none tracking-tight">Pathway Infrastructure</h1>
            <p className="text-sm text-muted-foreground mt-1">Personal pathways · saved on this device</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="hidden sm:flex gap-2" onClick={() => setLocation('/personality-test')}>
            <Rocket className="w-4 h-4 text-primary" />
            <span>Personality Test</span>
          </Button>
          <Dialog open={isNewOpen} onOpenChange={handleNewOpenChange}>
            <DialogTrigger asChild>
              <Button className="shrink-0" aria-label="New Pathway">
                <span className="sm:hidden">New</span>
                <span className="hidden sm:inline">New Pathway</span>
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>Create New Pathway</DialogTitle>
              </DialogHeader>
              <div className="grid gap-4 py-4 max-h-[60vh] overflow-y-auto px-1">
                <div className="grid gap-2">
                  <Label>Title</Label>
                  <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Master React" />
                </div>
                <div className="grid gap-2">
                  <Label>Description</Label>
                  <Textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="What will you accomplish?" />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label>Category</Label>
                    <Select value={category} onValueChange={(v: string) => setCategory(v as MissionCategory)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Object.keys(CATEGORY_COLORS).map(cat => (
                          <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label>Target Date (Optional)</Label>
                    <Input type="date" value={targetDate} onChange={e => setTargetDate(e.target.value)} />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground" role="status">Points and XP rewards are paused. Completing this pathway records personal progress only.</p>
                <div className="grid gap-2">
                  <Label>Milestones</Label>
                  {newMilestones.map((m, i) => (
                    <div key={i} className="flex gap-2">
                      <Input value={m} onChange={e => {
                        const newM = [...newMilestones];
                        newM[i] = e.target.value;
                        setNewMilestones(newM);
                      }} placeholder={`Milestone ${i + 1}`} />
                      <Button variant="ghost" size="icon" aria-label="Remove milestone" onClick={() => setNewMilestones(newMilestones.filter((_, idx) => idx !== i))}>
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  ))}
                  {newMilestones.length < 10 && (
                    <Button variant="outline" size="sm" className="w-full mt-2 gap-2" onClick={() => setNewMilestones([...newMilestones, ""])}>
                      <PlusCircle className="w-4 h-4" /> Add Milestone
                    </Button>
                  )}
                </div>

                {/* Task 2a: Repeats every day toggle */}
                <div className="grid gap-2">
                  <div className="flex items-center justify-between p-3 border rounded-[16px] bg-accent/5">
                    <div className="flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 text-muted-foreground" />
                      <div>
                        <Label className="cursor-pointer">Repeats every day</Label>
                        <p className="text-xs text-muted-foreground">Auto-resets daily. Points are temporarily paused.</p>
                      </div>
                    </div>
                    <Switch checked={repeatsDaily} onCheckedChange={setRepeatsDaily} aria-label="Repeats every day" />
                  </div>
                </div>

                {/* Task 2b/c: Attach Resource — brain OR link (mutually exclusive) */}
                <div className="grid gap-2">
                  <Label>Attach Resource</Label>
                  <div className="flex gap-1 p-1 bg-muted/50 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setAttachmentType("brain")}
                      className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${attachmentType === "brain" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    >
                      <BrainCircuit className="w-4 h-4" /> Attach Brain
                    </button>
                    <button
                      type="button"
                      onClick={() => setAttachmentType("link")}
                      className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${attachmentType === "link" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    >
                      <LinkIcon className="w-4 h-4" /> Attach Link
                    </button>
                  </div>
                  {attachmentType === "brain" ? (
                    <div className="space-y-2">
                      <Select value={attachedBrainId} onValueChange={setAttachedBrainId}>
                        <SelectTrigger><SelectValue placeholder="Pick a brain from your library" /></SelectTrigger>
                        <SelectContent>
                          {brains.length === 0 ? (
                            <SelectItem value="__none__" disabled>No brains yet — create one below</SelectItem>
                          ) : (
                            brains.map(b => (
                              <SelectItem key={b.id} value={b.id}>{b.title}</SelectItem>
                            ))
                          )}
                        </SelectContent>
                      </Select>
                      <Button variant="outline" size="sm" className="w-full gap-2" onClick={() => { setIsNewOpen(false); navigate("/library?create=brain"); }}>
                        <PlusCircle className="w-4 h-4" /> Build a new brain
                      </Button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Input placeholder="https://example.com/resource" value={attachedLinkUrl} onChange={e => setAttachedLinkUrl(e.target.value)} />
                      <Input placeholder="Label (optional)" value={attachedLinkLabel} onChange={e => setAttachedLinkLabel(e.target.value)} />
                    </div>
                  )}
                </div>
              </div>
              <DialogFooter>
                <Button onClick={handleCreate} disabled={!title.trim() || isCreating}>
                  {isCreating ? "Creating…" : "Create Mission"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </header>

      <Tabs defaultValue="systems" className="flex flex-col flex-1 min-h-0">
        <div className="border-b border-border/50 bg-card px-4 md:px-8">
          <TabsList aria-label="Missions categories" className="w-full justify-start h-12 bg-transparent overflow-x-auto flex-nowrap shrink-0">
            <TabsTrigger value="systems" className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-4 whitespace-nowrap">Systems</TabsTrigger>
            <TabsTrigger value="daily" className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-4 whitespace-nowrap">Daily Actions</TabsTrigger>
            <TabsTrigger value="accountability" className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-4 whitespace-nowrap">Accountability</TabsTrigger>
              <TabsTrigger value="progression" className="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-4 whitespace-nowrap">Progression</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="systems" className="flex-1 min-h-0 m-0">
          <div className="flex flex-col md:flex-row h-full">
        {/* Left Panel - Mission List */}
        <div className={`md:w-[400px] border-r border-border/50 flex flex-col bg-background/50 ${selectedMissionId ? 'hidden md:flex' : 'flex'}`}>
          <div className="p-4 border-b border-border/50">
            <Tabs value={filter} onValueChange={setFilter} className="w-full">
              <TabsList aria-label="Filter missions" className="grid grid-cols-4 w-full h-9">
                <TabsTrigger value="all" className="text-xs">All</TabsTrigger>
                <TabsTrigger value="active" className="text-xs">Active</TabsTrigger>
                <TabsTrigger value="completed" className="text-xs">Done</TabsTrigger>
                <TabsTrigger value="paused" className="text-xs">Paused</TabsTrigger>
              </TabsList>
            </Tabs>
            {recommendedCategory && (
              <div className="mt-4 p-3 bg-primary/10 border border-primary/20 rounded-[16px] flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold flex items-center gap-1.5"><Sparkles className="w-4 h-4 text-primary" /> Recommended for you</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">Based on your cognitive profile, try <span className="font-semibold text-primary">{recommendedCategory}</span> missions.</p>
                </div>
              </div>
            )}
          </div>
          
          <div className="flex-1 overflow-y-auto p-4 space-y-3 pb-24 md:pb-4">
            {filteredMissions.length === 0 ? (
              <div className="text-center p-8 text-muted-foreground">
                <Target className="w-12 h-12 mx-auto mb-4 opacity-20" />
                <p>No missions found.</p>
              </div>
            ) : (
              <motion.div
                initial="hidden"
                animate="visible"
                variants={{
                  hidden: { opacity: 0 },
                  visible: {
                    opacity: 1,
                    transition: { staggerChildren: 0.04 }
                  }
                }}
                className="space-y-4"
              >
                {filteredMissions.map(mission => {
                  const isSelected = mission.id === selectedMissionId;
                  const mStones = milestones.filter(m => m.missionId === mission.id);
                  const colorClass = CATEGORY_COLORS[mission.category] || CATEGORY_COLORS.Other;
                  
                  return (
                    <motion.div
                      key={mission.id}
                      variants={{
                        hidden: { opacity: 0, x: -20 },
                        visible: { 
                          opacity: 1, 
                          x: 0,
                          transition: { type: "spring", stiffness: 300, damping: 24 }
                        }
                      }}
                      style={{ contentVisibility: 'auto', containIntrinsicSize: '120px' }}
                    >
                      <Card 
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        className={`p-4 cursor-pointer transition-all border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isSelected ? 'border-primary ring-1 ring-primary/20 bg-primary/5' : 'hover:border-primary/50 hover:bg-accent/5'}`}
                        onClick={() => setSelectedMissionId(mission.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedMissionId(mission.id);
                          }
                        }}
                      >
                        <div className="flex justify-between items-start mb-2">
                          <Badge variant="outline" className={`${colorClass} uppercase text-[10px] font-bold tracking-wider`}>
                            {mission.category}
                          </Badge>
                          {mission.status === "completed" && <Badge variant="default" className="bg-primary/20 text-primary hover:bg-primary/30">Completed</Badge>}
                          {mission.status === "paused" && <Badge variant="secondary">Paused</Badge>}
                        </div>
                        <h3 className="font-semibold text-base mb-1 line-clamp-1">{mission.title}</h3>
                        <div className="flex items-center justify-between text-xs text-muted-foreground mb-3">
                          <span>{mStones.length} milestones</span>
                          <span className="flex items-center gap-1 text-yellow-500 font-medium">
                            Points paused
                          </span>
                        </div>
                        <div className="flex items-center gap-3">
                          <Progress value={mission.progress} className="h-1.5 flex-1" />
                          <span className="text-xs font-medium w-8 text-right">{mission.progress}%</span>
                        </div>
                      </Card>
                    </motion.div>
                  );
                })}
              </motion.div>
            )}
          </div>
        </div>

        {/* Right Panel - Mission Detail */}
        <div className={`flex-1 flex flex-col bg-card/30 ${!selectedMissionId ? 'hidden md:flex' : 'flex'}`}>
          {selectedMission ? (
            <>
              {/* Mission Detail Header with Back Button */}
              <div className="p-4 border-b border-border/50 flex items-center justify-between bg-card/50 backdrop-blur-md sticky top-0 z-10 shrink-0">
                <Button 
                  variant="outline" 
                  size="sm" 
                  onClick={() => setSelectedMissionId(null)}
                  className="gap-2 rounded-full border-border/60 hover:bg-accent/50 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Missions List</span>
                </Button>
                
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-muted-foreground/80 uppercase tracking-wider hidden sm:inline">
                    Mission Workspace
                  </span>
                  <span className="inline-flex h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-6 md:p-10 pb-24 md:pb-10">
                <div className="max-w-2xl mx-auto space-y-8">
                  {/* Header */}
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <Badge variant="outline" className={`${CATEGORY_COLORS[selectedMission.category] || CATEGORY_COLORS.Other} px-3 py-1 text-xs uppercase font-bold tracking-widest`}>
                        {selectedMission.category}
                      </Badge>
                      <div className="flex gap-2">
                        <Button variant="ghost" size="icon" aria-label="Edit mission" onClick={openEdit}><Edit className="w-4 h-4 text-muted-foreground" /></Button>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label="Delete mission" className="hover:text-destructive hover:bg-destructive/10"><Trash className="w-4 h-4" /></Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Delete Mission</AlertDialogTitle>
                              <AlertDialogDescription>Are you sure you want to delete this mission? This cannot be undone.</AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction onClick={handleDeleteConfirm} disabled={isDeleting}>
                                {isDeleting ? "Deleting…" : "Delete"}
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    </div>
                    <h2 className="text-3xl font-extrabold tracking-tight">{selectedMission.title}</h2>
                    <p className="text-muted-foreground text-lg leading-relaxed">{selectedMission.description}</p>
                    
                    <div className="flex flex-wrap gap-4 pt-2">
                      {selectedMission.targetDate && (
                        <div className="flex items-center gap-2 text-sm bg-accent/50 px-3 py-1.5 rounded-md border border-border/50">
                          <Calendar className="w-4 h-4 text-muted-foreground" />
                          <span>Target: <span className="font-medium text-foreground">{format(selectedMission.targetDate, "MMM d, yyyy")}</span></span>
                        </div>
                      )}
                      <div className="flex items-center gap-2 text-sm bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 px-3 py-1.5 rounded-md border border-yellow-500/20 font-semibold">
                        <Target className="w-4 h-4" />
                        Points paused
                      </div>
                      {selectedMission.attachment?.type === "brain" && selectedMission.attachment.brainId && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1.5 h-8"
                          onClick={() => setLocation(`/library?brainId=${encodeURIComponent(selectedMission.attachment!.brainId!)}`)}
                        >
                          <BrainCircuit className="w-3.5 h-3.5 text-primary" />
                          <span>{selectedMission.attachment.brainTitle || "Attached Brain"}</span>
                        </Button>
                      )}
                      {selectedMission.attachment?.type === "link" && selectedMission.attachment.url && safeMissionLinkUrl(selectedMission.attachment.url) && (
                        <a
                          href={safeMissionLinkUrl(selectedMission.attachment.url)!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm bg-accent/50 hover:bg-accent px-3 py-1.5 rounded-md border border-border/50 text-primary hover:underline"
                        >
                          <LinkIcon className="w-3.5 h-3.5" />
                          <span>{selectedMission.attachment.label || selectedMission.attachment.url}</span>
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Progress Section */}
                  <div className="bg-card border border-border/50 rounded-[16px] p-6 shadow-sm">
                    <div className="flex items-center justify-between mb-6">
                      <h3 className="font-bold text-lg">Milestones</h3>
                      <div className="text-2xl font-black text-primary">{selectedMission.progress}%</div>
                    </div>
                    
                    <div className="space-y-3">
                      {selectedMilestones.length === 0 ? (
                        <p className="text-sm text-muted-foreground italic">No milestones added.</p>
                      ) : (
                        selectedMilestones.map(ms => (
                          <div key={ms.id} className="flex flex-col gap-2 p-3 rounded-[16px] border bg-background hover:bg-accent/5 border-border/50 transition-colors">
                            <div className="flex items-start gap-4">
                              <Checkbox 
                                id={ms.id} 
                                checked={ms.completed} 
                                onCheckedChange={() => {
                                  if (!ms.completed) {
                                    triggerHaptic("success");
                                  } else {
                                    triggerHaptic("selection");
                                  }
                                  void toggleMilestone(ms.id).catch((error) => {
                                    toast({
                                      title: "Couldn't update milestone",
                                      description: error instanceof Error ? error.message : "Please try again.",
                                      variant: "destructive",
                                    });
                                  });
                                }} 
                                className="mt-1 w-5 h-5"
                              />
                              <button
                                type="button"
                                aria-expanded={expandedMilestoneId === ms.id}
                                className="flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                                onClick={() => setExpandedMilestoneId(expandedMilestoneId === ms.id ? null : ms.id)}
                              >
                                <span
                                  className={`block text-base font-medium transition-colors ${ms.completed ? 'text-muted-foreground line-through' : 'text-foreground'}`}
                                >
                                  {ms.title}
                                </span>
                                {ms.completed && ms.completedAt && (
                                  <p className="text-xs text-primary/70 mt-1">Completed {format(ms.completedAt, "MMM d")}</p>
                                )}
                              </button>
                            </div>
                            
                            {expandedMilestoneId === ms.id && (
                              <div className="pl-9 pr-2 pb-2 space-y-3 mt-2 animate-in fade-in slide-in-from-top-2">
                                <MilestoneResources
                                  resources={ms.resources ?? []}
                                  brains={brains}
                                  posts={myPosts}
                                  onChange={(resources) =>
                                    updateMilestone(ms.id, { resources }).catch((error) => {
                                      toast({
                                        title: "Couldn't update attachments",
                                        description: error instanceof Error ? error.message : "Please try again.",
                                        variant: "destructive",
                                      });
                                    })
                                  }
                                />
                                <Textarea 
                                  placeholder="Add notes, reflections, or evidence of completion..." 
                                  className="min-h-[80px] bg-muted/30"
                                  value={milestoneNotes[ms.id] || ""}
                                  onChange={(e) => setMilestoneNotes({...milestoneNotes, [ms.id]: e.target.value})}
                                />
                                <div className="flex items-center justify-between gap-2">
                                  <Button size="sm" className="ml-auto h-7 text-xs" onClick={() => handleSaveMilestoneNotes(ms.id)}>Save Notes</Button>
                                </div>
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Actions */}
                  {selectedMission.status !== "completed" && (
                    <div className="flex justify-end pt-4">
                      <Button 
                        size="lg" 
                        disabled={isCompleting}
                        onClick={() => {
                          if (submittingCompleteRef.current) return;
                          submittingCompleteRef.current = true;
                          setIsCompleting(true);
                          triggerHaptic("success");
                          void completeMission(selectedMission.id)
                            .catch((error) => {
                              toast({
                                title: "Couldn't complete mission",
                                description: error instanceof Error ? error.message : "Please try again.",
                                variant: "destructive",
                              });
                            })
                            .finally(() => {
                              submittingCompleteRef.current = false;
                              setIsCompleting(false);
                            });
                        }}
                        className={`gap-2 font-bold ${allMilestonesDone ? 'shadow-lg shadow-primary/20 animate-pulse' : ''}`}
                        variant={allMilestonesDone ? "default" : "secondary"}
                      >
                        <CheckCircle2 className="w-5 h-5" />
                        {isCompleting ? "Completing…" : "Complete Mission"}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8">
              <div className="w-20 h-20 bg-muted/50 rounded-full flex items-center justify-center mb-6">
                <Rocket className="w-10 h-10 opacity-50" />
              </div>
              <h3 className="text-xl font-bold mb-2">Select a Mission</h3>
              <p className="max-w-xs text-center">Choose a mission to view details and track milestones. Points are paused.</p>
            </div>
          )}
        </div>
        </div>
        </TabsContent>

        <TabsContent value="daily" className="flex-1 p-6 overflow-y-auto m-0">
          <div className="max-w-4xl mx-auto space-y-6">
            <h2 className="text-2xl font-bold tracking-tight">Daily Actions</h2>
            <Card className="p-6">
              <p className="text-muted-foreground">Log your daily repetitions, habits, and actionable steps towards your pathways.</p>
              <div className="mt-6 space-y-4">
                {habits.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <CheckCircle2 className="w-10 h-10 mx-auto opacity-40 mb-3" />
                    <p className="font-medium">No habits yet</p>
                    <p className="text-sm">Habits are created when you attach them to mission milestones — open a mission and attach one to start a streak.</p>
                  </div>
                ) : (
                  habits.map((habit) => {
                    const doneToday = habit.completionLog.includes(today);
                    return (
                      <div key={habit.id} className="flex items-center gap-4 p-4 border rounded-[16px] bg-accent/5">
                        <div className={`w-12 h-12 rounded-full bg-primary/20 flex items-center justify-center flex-shrink-0`}>
                          <CheckCircle2 className={`w-6 h-6 ${doneToday ? "text-primary fill-current" : "text-primary"}`} />
                        </div>
                        <div className="min-w-0">
                          <h4 className="font-semibold truncate">{habit.newRoutine}</h4>
                          <p className="text-sm text-muted-foreground">
                            {habit.timing === "before" ? "Before" : "After"} {habit.anchorHabit} • {habit.completionLog.length} log{habit.completionLog.length === 1 ? "" : "s"} • target {habit.targetStreak}d
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          className="ml-auto flex-shrink-0"
                          disabled={doneToday}
                          onClick={() => {
                            triggerHaptic("light");
                            void markCompletedToday(habit.id).catch((error) => {
                              toast({
                                title: "Couldn't log habit completion",
                                description: error instanceof Error ? error.message : "Please try again.",
                                variant: "destructive",
                              });
                            });
                          }}
                        >
                          {doneToday ? "Done today" : "Complete"}
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="accountability" className="flex-1 p-6 overflow-y-auto m-0">
          <div className="max-w-4xl mx-auto space-y-6">
            <h2 className="text-2xl font-bold tracking-tight">Accountability</h2>
            <Card className="p-6">
              <p className="text-muted-foreground">Review the commitments and milestones you have completed on this device. Community verification and shared accountability are not connected.</p>
              <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-6 border rounded-[16px] bg-accent/5 text-center">
                  <h3 className="text-lg font-semibold mb-2">Not tracked</h3>
                  <p className="text-sm text-muted-foreground font-medium uppercase tracking-wider">Verified Streak</p>
                  <p className="text-xs text-muted-foreground mt-1">Automatic streak scoring is paused.</p>
                </div>
                <div className="p-6 border rounded-[16px] bg-accent/5 text-center">
                  <h3 className="text-4xl font-bold text-green-500 mb-2">{completionRate}%</h3>
                  <p className="text-sm text-muted-foreground font-medium uppercase tracking-wider">Milestone Completion</p>
                  <p className="text-xs text-muted-foreground mt-1">{completedMilestones} of {milestones.length} milestones completed</p>
                </div>
              </div>
            </Card>
          </div>
        </TabsContent>



        <TabsContent value="progression" className="flex-1 p-6 overflow-y-auto m-0">
          <div className="max-w-4xl mx-auto space-y-6">
            <h2 className="text-2xl font-bold tracking-tight">Progression Tracker</h2>
            <Card className="p-6">
              <p className="text-muted-foreground">View your overall evolution across all active systems and domains.</p>
              <div className="mt-8 space-y-6">
                <div className="rounded-lg border border-dashed p-4" role="status">
                  <p className="font-semibold">Points and levels are paused</p>
                  <p className="mt-1 text-sm text-muted-foreground">This screen shows your own saved mission and milestone completion only. It does not award XP or calculate a public reputation score.</p>
                </div>
                {categoryStats.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No missions yet — create a pathway to start tracking domain progress.</p>
                ) : (
                  categoryStats.map(({ category, avg, count }) => (
                    <div key={category}>
                      <div className="flex justify-between mb-2">
                        <span className="font-semibold">{category}</span>
                        <span className="text-muted-foreground">{avg}% avg • {count} mission{count === 1 ? "" : "s"}</span>
                      </div>
                      <Progress value={avg} className="h-3" />
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* Edit Dialog */}
      <Dialog open={isEditOpen} onOpenChange={handleEditOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Mission</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label>Title</Label>
              <Input value={title} onChange={e => setTitle(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label>Description</Label>
              <Textarea value={description} onChange={e => setDescription(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label>Category</Label>
                <Select value={category} onValueChange={(v: string) => setCategory(v as MissionCategory)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.keys(CATEGORY_COLORS).map(cat => (
                      <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label>Target Date (Optional)</Label>
                <Input type="date" value={targetDate} onChange={e => setTargetDate(e.target.value)} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground" role="status">XP rewards are paused and cannot be edited. Existing mission data is retained.</p>

            {/* Task 2a: Repeats every day toggle */}
            <div className="grid gap-2">
              <div className="flex items-center justify-between p-3 border rounded-[16px] bg-accent/5">
                <div className="flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 text-muted-foreground" />
                  <div>
                    <Label className="cursor-pointer">Repeats every day</Label>
                    <p className="text-xs text-muted-foreground">Auto-resets daily. Points are temporarily paused.</p>
                  </div>
                </div>
                <Switch checked={repeatsDaily} onCheckedChange={setRepeatsDaily} aria-label="Repeats every day" />
              </div>
            </div>

            {/* Task 2b/c: Attach Resource — brain OR link (mutually exclusive) */}
            <div className="grid gap-2">
              <Label>Attach Resource</Label>
              <div className="flex gap-1 p-1 bg-muted/50 rounded-lg">
                <button
                  type="button"
                  onClick={() => setAttachmentType("brain")}
                  className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${attachmentType === "brain" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  <BrainCircuit className="w-4 h-4" /> Attach Brain
                </button>
                <button
                  type="button"
                  onClick={() => setAttachmentType("link")}
                  className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${attachmentType === "link" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  <LinkIcon className="w-4 h-4" /> Attach Link
                </button>
              </div>
              {attachmentType === "brain" ? (
                <div className="space-y-2">
                  <Select value={attachedBrainId} onValueChange={setAttachedBrainId}>
                    <SelectTrigger><SelectValue placeholder="Pick a brain from your library" /></SelectTrigger>
                    <SelectContent>
                      {brains.length === 0 ? (
                        <SelectItem value="__none__" disabled>No brains yet — create one in the Library</SelectItem>
                      ) : (
                        brains.map(b => (
                          <SelectItem key={b.id} value={b.id}>{b.title}</SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                  <Button variant="outline" size="sm" className="w-full gap-2" onClick={() => { setIsEditOpen(false); navigate("/library?create=brain"); }}>
                    <PlusCircle className="w-4 h-4" /> Build a new brain
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  <Input placeholder="https://example.com/resource" value={attachedLinkUrl} onChange={e => setAttachedLinkUrl(e.target.value)} />
                  <Input placeholder="Label (optional)" value={attachedLinkLabel} onChange={e => setAttachedLinkLabel(e.target.value)} />
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button onClick={handleEditSave} disabled={!title.trim() || isSavingEdit}>
              {isSavingEdit ? "Saving…" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
