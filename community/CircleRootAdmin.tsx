import { useState, useEffect, type ReactNode } from "react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Shield, Users, Activity, Radio, BookOpen, AlertTriangle, FileText } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useCommunities } from "@/hooks/use-communities";
import type { SharedCircleMember } from "@/lib/api/communities";

interface Props {
  communityId: string;
  communityName: string;
}

export function CircleRootAdmin({ communityId, communityName }: Props) {
  const [open, setOpen] = useState(false);
  const { toast } = useToast();
  const {
    communities, updateCharter, transferStewardship, promoteToCurator,
    demoteToContributor, makeObserver, approveJoinRequest, fetchMembers, isShared,
  } = useCommunities();
  const [circleMembers, setCircleMembers] = useState<SharedCircleMember[]>([]);
  const [selectedMemberUsername, setSelectedMemberUsername] = useState("");
  const [memberDirectoryError, setMemberDirectoryError] = useState<string | null>(null);
  const community = communities.find((c) => c.id === communityId);
  const currentRole = community?.role ?? (community?.joinStatus === "member" ? "contributor" : null);

  // Phase 4/5: charter editor draft state, seeded from the live record.
  const [missionDraft, setMissionDraft] = useState(community?.charter?.mission ?? "");
  const [scopeDraft, setScopeDraft] = useState(community?.charter?.scope ?? "");

  // Keep drafts in sync when the Community record loads or the selected
  // Circle changes. Guarded by the saved charter value, so typing in the
  // draft does not trigger a reset (community.charter is unchanged until save).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- synchronize edit drafts when the selected persisted Circle changes; typing does not mutate the source charter.
    setMissionDraft(community?.charter?.mission ?? "");
    setScopeDraft(community?.charter?.scope ?? "");
  }, [communityId, community?.charter?.mission, community?.charter?.scope]);

  useEffect(() => {
    if (!open || !isShared) return;
    let active = true;
    void fetchMembers(communityId).then((members) => {
      if (!active) return;
      setCircleMembers(members);
      setSelectedMemberUsername((current) =>
        members.some((member) => member.username === current) ? current : "",
      );
    }).catch((error) => {
      if (!active) return;
      setMemberDirectoryError(error instanceof Error ? error.message : "Could not load Circle members.");
    });
    return () => { active = false; };
  }, [open, isShared, communityId, fetchMembers]);

  const selectedMember = circleMembers.find((member) => member.username === selectedMemberUsername);
  const canManageMembers = currentRole === "steward";
  const canApproveMembers = currentRole === "steward" || currentRole === "curator";

  // M-1 fix: one mutation at a time. Admin writes (approve/role change/
  // stewardship transfer/charter save) re-enable only after the request
  // settles, so double-clicks cannot fire duplicate mutations and fast
  // clicks cannot race the member-list refresh.
  const [pendingAction, setPendingAction] = useState<
    "approve" | "promote" | "demote" | "observer" | "transfer" | "charter" | null
  >(null);
  // E5: stewardship transfer is destructive and one-directional in effect —
  // require the admin to type the member's username before the transfer runs.
  const [transferConfirmName, setTransferConfirmName] = useState<string | null>(null);
  const [transferConfirmInput, setTransferConfirmInput] = useState("");
  const runAdminAction = async (
    action: NonNullable<typeof pendingAction>,
    work: () => Promise<unknown>,
    success: { title: string; description: string },
    failureTitle: string,
    refreshMembers = false,
  ) => {
    if (pendingAction) return;
    setPendingAction(action);
    try {
      await work();
      toast(success);
      if (refreshMembers) {
        try {
          setCircleMembers(await fetchMembers(communityId));
        } catch {
          // Best-effort refresh: a directory failure must never report the
          // committed mutation as failed.
          setMemberDirectoryError("Member list is out of date — close and reopen to refresh.");
        }
      }
    } catch (error) {
      toast({ title: failureTitle, description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setPendingAction(null);
    }
  };
  
  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        setMemberDirectoryError(null);
        if (!nextOpen) {
          setCircleMembers([]);
          setSelectedMemberUsername("");
        }
      }}
    >
      <SheetTrigger asChild>
        <Button variant="outline" size="sm" className="w-full mt-4 flex items-center gap-2 border-primary/20 hover:bg-primary/5 text-primary">
          <Shield className="w-4 h-4" />
          /root CircleSteward
        </Button>
      </SheetTrigger>
      <SheetContent side="bottom" className="h-[85vh] sm:h-[85vh] p-0 flex flex-col rounded-t-xl">
        <div className="p-6 border-b flex items-center justify-between bg-muted/30">
          <div>
            <SheetTitle className="text-2xl font-mono flex items-center gap-2">
              <Shield className="w-6 h-6 text-primary" />
              /root Workspace
            </SheetTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Advanced Circle configuration for: <span className="font-semibold text-foreground">{communityName}</span>
            </p>
          </div>
          <Badge variant="outline" className="bg-primary/10 text-primary uppercase tracking-widest text-xs font-mono">
            Owner Access
          </Badge>
        </div>

        <Tabs defaultValue="active-relay" className="flex-1 flex flex-col md:flex-row overflow-hidden">
          <TabsList className="h-auto md:w-64 flex flex-row md:flex-col justify-start items-stretch bg-muted/10 border-r rounded-none p-4 gap-2 overflow-x-auto md:overflow-y-auto">
            <TabsTrigger value="active-relay" className="justify-start gap-2 data-[state=active]:bg-primary/10 data-[state=active]:text-primary">
              <Radio className="w-4 h-4" /> Active Relay Engine
            </TabsTrigger>
            <TabsTrigger value="content" className="justify-start gap-2">
              <BookOpen className="w-4 h-4" /> Content Configuration
            </TabsTrigger>
            <TabsTrigger value="moderation" className="justify-start gap-2">
              <AlertTriangle className="w-4 h-4" /> Moderation & Rules
            </TabsTrigger>
            <TabsTrigger value="charter" className="justify-start gap-2">
              <FileText className="w-4 h-4" /> Charter
            </TabsTrigger>
            <TabsTrigger value="roles" className="justify-start gap-2">
              <Users className="w-4 h-4" /> Member Roles
            </TabsTrigger>
            <TabsTrigger value="recommendations" className="justify-start gap-2">
              <Activity className="w-4 h-4" /> Recommendation Engine
            </TabsTrigger>
          </TabsList>

          <div className="flex-1 overflow-y-auto p-6 bg-background">
            <TabsContent value="active-relay" className="m-0 space-y-6">
              <div>
                <h3 className="text-lg font-bold">Circle Relay</h3>
                <p className="text-sm text-muted-foreground">The relay, semantic matching and routing actions are not connected to a verified server service yet.</p>
              </div>
              <div role="status" className="rounded-xl border border-dashed p-5 space-y-2">
                <Badge variant="outline" className="text-muted-foreground">Unavailable</Badge>
                <p className="text-sm font-medium">Circle relay is not active in this release.</p>
                <p className="text-sm text-muted-foreground">Members cannot route questions or circulate unanswered requests. No success rate, hop count, response time, contributor ranking or usage analytics are fabricated or displayed.</p>
              </div>
            </TabsContent>

            <TabsContent value="content" className="m-0 space-y-6">
              <div>
                <h3 className="text-lg font-bold">Content Configuration</h3>
                <p className="text-sm text-muted-foreground">Publishing permissions must be enforced by the server before they can be configured here.</p>
              </div>
              <div role="status" className="rounded-xl border border-dashed p-5 space-y-2">
                <Badge variant="outline" className="text-muted-foreground">Unavailable</Badge>
                <p className="text-sm text-muted-foreground">These content-type controls are not persisted or enforced. They are unavailable until server-side Circle publishing policies are implemented and verified.</p>
              </div>
            </TabsContent>

            <TabsContent value="moderation" className="m-0 space-y-6">
              <div>
                <h3 className="text-lg font-bold">Moderation & Rules</h3>
                <p className="text-sm text-muted-foreground">Moderation settings are not yet connected to server-enforced review workflows.</p>
              </div>
              <div role="status" className="rounded-xl border border-dashed p-5 space-y-2">
                <Badge variant="outline" className="text-muted-foreground">Unavailable</Badge>
                <p className="text-sm text-muted-foreground">Saving custom rules, review periods and member acceptance is disabled until the API and database policy are implemented.</p>
              </div>
            </TabsContent>
            
            <TabsContent value="recommendations" className="m-0 space-y-6">
              <div>
                <h3 className="text-lg font-bold">Recommendation Engine</h3>
                <p className="text-sm text-muted-foreground">Circle recommendations are not yet connected to a verified ranking or discovery service.</p>
              </div>
              <div role="status" className="rounded-xl border border-dashed p-5 space-y-2">
                <Badge variant="outline" className="text-muted-foreground">Unavailable</Badge>
                <p className="text-sm text-muted-foreground">Recommendation settings are intentionally unavailable rather than pretending to change ranking or member discovery.</p>
              </div>
            </TabsContent>

            <TabsContent value="roles" className="m-0 space-y-6">
              <div>
                <h3 className="text-lg font-bold">Member Roles</h3>
                <p className="text-sm text-muted-foreground">Manage permissions across hierarchy levels.</p>
              </div>

              {/* Phase 5: functional role management for the current viewer.
                  Local-first: the `role` lives on this user's Community
                  record. Cross-user promotion needs a member directory. */}
              <div className="p-4 border rounded-[16px] bg-card space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium">Your role in this Circle</span>
                  <Badge variant="outline" className="bg-primary/10 text-primary uppercase tracking-widest text-xs font-mono">
                    {currentRole ?? "none"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Stewards manage membership, assign Curators and Contributors, and transfer stewardship. Curators can approve pending join requests.
                </p>
                {!isShared && (
                  <p className="text-[11px] text-muted-foreground/70">
                    Shared Circles are disabled in this build. These controls activate only after the server feature gate is enabled.
                  </p>
                )}
                {isShared && (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="circle-member-target">Select a member</Label>
                      <select
                        id="circle-member-target"
                        value={selectedMemberUsername}
                        onChange={(event) => setSelectedMemberUsername(event.target.value)}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                      >
                        <option value="">Choose a Circle member…</option>
                        {circleMembers.map((member) => (
                          <option key={member.username} value={member.username}>
                            {member.displayName} (@{member.username}) — {member.membershipStatus}
                          </option>
                        ))}
                      </select>
                    </div>
                    {memberDirectoryError && <p role="alert" className="text-xs text-destructive">{memberDirectoryError}</p>}
                    {selectedMember && (
                      <p className="text-xs text-muted-foreground">
                        Selected: @{selectedMember.username} · {selectedMember.role} · {selectedMember.membershipStatus}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {selectedMember?.membershipStatus === "pending" && canApproveMembers && (
                        <Button size="sm" disabled={pendingAction !== null} aria-busy={pendingAction === "approve"} onClick={() => void runAdminAction(
                          "approve",
                          () => approveJoinRequest(communityId, selectedMember.username),
                          { title: "Join request approved", description: `@${selectedMember.username} is now a member.` },
                          "Approval failed",
                          true,
                        )}>
                          Approve Request
                        </Button>
                      )}
                      {selectedMember?.membershipStatus === "active" && selectedMember.role !== "steward" && canManageMembers && (
                        <>
                          <Button variant="outline" size="sm" disabled={pendingAction !== null} aria-busy={pendingAction === "promote"} onClick={() => void runAdminAction(
                            "promote",
                            () => promoteToCurator(communityId, selectedMember.username),
                            { title: "Role updated", description: `@${selectedMember.username} is now a Curator.` },
                            "Role update failed",
                            true,
                          )}>Make Curator</Button>
                          <Button variant="outline" size="sm" disabled={pendingAction !== null} aria-busy={pendingAction === "demote"} onClick={() => void runAdminAction(
                            "demote",
                            () => demoteToContributor(communityId, selectedMember.username),
                            { title: "Role updated", description: `@${selectedMember.username} is now a Contributor.` },
                            "Role update failed",
                            true,
                          )}>Make Contributor</Button>
                          <Button variant="outline" size="sm" disabled={pendingAction !== null} aria-busy={pendingAction === "observer"} onClick={() => void runAdminAction(
                            "observer",
                            () => makeObserver(communityId, selectedMember.username),
                            { title: "Role updated", description: `@${selectedMember.username} is now an Observer.` },
                            "Role update failed",
                            true,
                          )}>Make Observer</Button>
                          {transferConfirmName === selectedMember.username ? (
                            <div className="flex flex-col gap-2 border border-destructive/30 rounded-[12px] p-3 bg-destructive/5">
                              <p className="text-xs text-muted-foreground">
                                Type <span className="font-semibold text-foreground">{selectedMember.username}</span> to confirm.
                                They become the steward immediately and can manage everything in this Circle, including transferring it back.
                              </p>
                              <input
                                className="h-8 rounded-[8px] border border-border/60 bg-background px-2 text-sm"
                                placeholder={selectedMember.username}
                                value={transferConfirmInput}
                                onChange={(e) => setTransferConfirmInput(e.target.value)}
                                aria-label="Type the member's username to confirm transfer"
                              />
                              <div className="flex gap-2">
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  disabled={pendingAction !== null || transferConfirmInput.trim() !== selectedMember.username}
                                  aria-busy={pendingAction === "transfer"}
                                  onClick={() => {
                                    setTransferConfirmName(null);
                                    setTransferConfirmInput("");
                                    void runAdminAction(
                                      "transfer",
                                      () => transferStewardship(communityId, selectedMember.username),
                                      { title: "Stewardship transferred", description: `@${selectedMember.username} is now the Circle steward.` },
                                      "Transfer failed",
                                      true,
                                    );
                                  }}
                                >Confirm transfer</Button>
                                <Button variant="outline" size="sm" onClick={() => { setTransferConfirmName(null); setTransferConfirmInput(""); }}>Cancel</Button>
                              </div>
                            </div>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={pendingAction !== null}
                              onClick={() => { setTransferConfirmName(selectedMember.username); setTransferConfirmInput(""); }}
                            >Transfer Stewardship</Button>
                          )}
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            </TabsContent>

            <TabsContent value="charter" className="m-0 space-y-6">
              <div>
                <h3 className="text-lg font-bold">Circle Charter</h3>
                <p className="text-sm text-muted-foreground">The mission and scope of this Circle. Visible on the Room card and detail panel.</p>
              </div>
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Mission</Label>
                  <Textarea
                    value={missionDraft}
                    onChange={(e) => setMissionDraft(e.target.value)}
                    placeholder="One sentence: what does this Circle exist to do?"
                    className="min-h-[80px]"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Scope</Label>
                  <Textarea
                    value={scopeDraft}
                    onChange={(e) => setScopeDraft(e.target.value)}
                    placeholder="What's in-bounds vs out-of-bounds for this Circle?"
                    className="min-h-[80px]"
                  />
                </div>
                <Button
                  disabled={!community || (isShared ? currentRole !== "steward" : !community.createdBy) || pendingAction !== null}
                  aria-busy={pendingAction === "charter"}
                  onClick={() => void runAdminAction(
                    "charter",
                    () => updateCharter({ communityId, mission: missionDraft.trim(), scope: scopeDraft.trim() }),
                    { title: "Charter Saved", description: "This Circle's mission and scope were updated." },
                    "Couldn't save charter",
                  )}
                >
                  Save Charter
                </Button>
              </div>
            </TabsContent>

          </div>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

function Badge({ children, className, variant: _variant }: { children: ReactNode; className?: string; variant?: string }) {
  return <span className={`px-2 py-1 rounded-full text-xs font-semibold ${className}`}>{children}</span>;
}
