import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { UserProfile } from "@/lib/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { useCommunities } from "@/hooks/use-communities";
import {
  Award,
  Briefcase,
  Camera,
  ChevronDown,
  GraduationCap,
  Handshake,
  Heart,
  Info,
  MapPin,
  Music,
  Pencil,
  Phone,
  Plus,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import {
  audienceFor,
  formatList,
  parseList,
  validateProfileDraft,
  type ProfileAudience,
  type ProfileAudienceKey,
} from "@/lib/profile-patch";
import {
  ACCESSIBILITY_SUGGESTIONS,
  NEED_SUGGESTIONS,
  OFFER_SUGGESTIONS,
} from "@/lib/match-tags";
import { TagInput } from "@/profile/TagInput";

interface EditProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: UserProfile;
  // onSave may return a Promise while the profile API persists the update.
  // Await it so failures surface instead of showing a false success toast.
  onSave: (profile: Partial<UserProfile>) => void | Promise<void>;
}

const CATEGORIES: NonNullable<UserProfile["category"]>[] = [
  "Blogger",
  "Political Figure",
  "Creator",
  "Artist",
  "Business",
  "Developer",
  "Student",
  "Researcher",
  "Public Figure",
  "Personal",
  "Other",
];

const AUDIENCE_LABELS: Record<ProfileAudience, string> = {
  public: "Public",
  only_me: "Only me",
};

const INTEREST_GROUPS: Array<{ key: "music" | "tvShows" | "movies" | "games" | "sports"; label: string }> = [
  { key: "music", label: "Music" },
  { key: "tvShows", label: "TV shows" },
  { key: "movies", label: "Movies" },
  { key: "games", label: "Games" },
  { key: "sports", label: "Sports teams and athletes" },
];

/**
 * Edit profile.
 *
 * Organised the way the reference flow is: one long accordion of sections, each
 * row showing its current value, with an audience chip wherever visibility is
 * meaningful. It replaces the old three-tab form, which mixed persisted and
 * cosmetic inputs (a timezone select and two toggles that were never saved).
 *
 * All new fields live inside the existing `personal_details` jsonb. The save
 * path is sanitised by `buildProfilePatch` in AuthContext, so passing this whole
 * document to `onSave` can no longer break the strict API schema.
 */
export function EditProfileModal({ isOpen, onClose, profile, onSave }: EditProfileModalProps) {
  const [editedProfile, setEditedProfile] = useState<UserProfile>(profile);
  const [isSaving, setIsSaving] = useState(false);
  const [openSection, setOpenSection] = useState<string>("intro");
  const { toast } = useToast();
  const { communities } = useCommunities();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate modal-open sync of the profile prop into editable form state; the form is user-editable and resets on each open.
      setEditedProfile(profile);
    }
  }, [isOpen, profile]);

  const details = editedProfile.personalDetails ?? {};
  const family = editedProfile.family ?? {};
  const tags = editedProfile.tags ?? {};
  const offersTags = editedProfile.offersTags ?? [];
  const needsTags = editedProfile.needsTags ?? [];
  const accessibilityTags = editedProfile.accessibilityTags ?? [];

  const updatePersonal = (patch: Partial<NonNullable<UserProfile["personalDetails"]>>) => {
    setEditedProfile((prev) => ({
      ...prev,
      personalDetails: { ...prev.personalDetails, ...patch },
    }));
  };

  const updateFamily = (patch: Partial<NonNullable<UserProfile["family"]>>) => {
    setEditedProfile((prev) => ({ ...prev, family: { ...prev.family, ...patch } }));
  };

  const updateTags = (patch: Partial<NonNullable<UserProfile["tags"]>>) => {
    setEditedProfile((prev) => ({ ...prev, tags: { ...prev.tags, ...patch } }));
  };

  const setAudience = (key: ProfileAudienceKey, value: ProfileAudience) => {
    updatePersonal({ visibility: { ...details.visibility, [key]: value } });
  };

  const joinedCommunities = communities.filter(
    (community) => community.joinStatus === "member" || community.role,
  );

  const handleSave = async () => {
    if (isSaving) return;
    const issues = validateProfileDraft(editedProfile);
    if (issues.length > 0) {
      toast({ title: "Check these fields", description: issues[0], variant: "destructive" });
      return;
    }
    setIsSaving(true);
    try {
      await onSave(editedProfile);
      toast({ title: "Profile updated", description: "Your changes were saved." });
      onClose();
    } catch (error) {
      toast({
        title: "Couldn't save profile",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="flex h-[85vh] flex-col gap-0 p-0 sm:max-w-[600px]">
        <DialogHeader className="border-b px-5 py-4">
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="h-4 w-4 text-primary" aria-hidden="true" /> Edit profile
          </DialogTitle>
          <DialogDescription>
            Changes are saved together. Fields marked Only me are hidden from everyone else.
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="flex-1">
          <div className="divide-y divide-border/60">
            <Section
              id="intro"
              icon={<Info className="h-4 w-4" />}
              title="Intro"
              summary={editedProfile.bio?.trim() || "Add a short bio"}
              open={openSection === "intro"}
              onToggle={setOpenSection}
            >
              <Field label="Display name">
                <Input
                  value={editedProfile.displayName}
                  maxLength={80}
                  onChange={(event) =>
                    setEditedProfile({ ...editedProfile, displayName: event.target.value })
                  }
                />
              </Field>
              <Field
                label="Bio"
                hint={`${editedProfile.bio?.length ?? 0} / 250`}
              >
                <Textarea
                  value={editedProfile.bio}
                  rows={3}
                  className="resize-none"
                  onChange={(event) => {
                    if (event.target.value.length <= 250) {
                      setEditedProfile({ ...editedProfile, bio: event.target.value });
                    }
                  }}
                />
              </Field>
              <Field label="Pinned details" hint="One line shown near your name">
                <Input
                  value={editedProfile.pinnedDetails ?? ""}
                  maxLength={1000}
                  placeholder="E.g. Looking for co-founders"
                  onChange={(event) =>
                    setEditedProfile({ ...editedProfile, pinnedDetails: event.target.value })
                  }
                />
              </Field>
              <Field label="Profile picture URL" hint="HTTPS only">
                <div className="relative">
                  <Camera
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    value={editedProfile.avatarUrl ?? ""}
                    placeholder="https://…"
                    className="pl-9"
                    onChange={(event) =>
                      setEditedProfile({ ...editedProfile, avatarUrl: event.target.value })
                    }
                  />
                </div>
              </Field>
            </Section>

            <Section
              id="category"
              icon={<Sparkles className="h-4 w-4" />}
              title="Category"
              summary={editedProfile.category ?? "Select a category"}
              open={openSection === "category"}
              onToggle={setOpenSection}
            >
              <Field label="Category">
                <Select
                  value={editedProfile.category ?? ""}
                  onValueChange={(value) =>
                    setEditedProfile({ ...editedProfile, category: value as UserProfile["category"] })
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.map((category) => (
                      <SelectItem key={category} value={category}>
                        {category}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </Section>

            <Section
              id="personal"
              icon={<Heart className="h-4 w-4" />}
              title="Personal details"
              summary={[details.location, family.relationship].filter(Boolean).join(" · ") || "Add details"}
              open={openSection === "personal"}
              onToggle={setOpenSection}
            >
              <Field label="Location" audience={audienceFor(editedProfile, "location")} onAudience={(value) => setAudience("location", value)}>
                <Input
                  value={details.location ?? ""}
                  maxLength={160}
                  onChange={(event) => updatePersonal({ location: event.target.value })}
                />
              </Field>
              <Field label="Birthday" audience={audienceFor(editedProfile, "birthday")} onAudience={(value) => setAudience("birthday", value)}>
                <Input
                  type="date"
                  value={details.birthday ?? ""}
                  onChange={(event) => updatePersonal({ birthday: event.target.value })}
                />
              </Field>
              <Field label="Gender" audience={audienceFor(editedProfile, "gender")} onAudience={(value) => setAudience("gender", value)}>
                <Input
                  value={details.gender ?? ""}
                  maxLength={40}
                  onChange={(event) => updatePersonal({ gender: event.target.value })}
                />
              </Field>
              <Field label="Relationship status" audience={audienceFor(editedProfile, "relationship")} onAudience={(value) => setAudience("relationship", value)}>
                <Input
                  value={family.relationship ?? ""}
                  maxLength={80}
                  placeholder="E.g. In a relationship"
                  onChange={(event) => updateFamily({ relationship: event.target.value })}
                />
              </Field>
              <Field label="Languages" hint="Comma separated">
                <Input
                  value={formatList(details.languages)}
                  onChange={(event) => updatePersonal({ languages: parseList(event.target.value, 20, 40) })}
                />
              </Field>
            </Section>

            <Section
              id="contact"
              icon={<Phone className="h-4 w-4" />}
              title="Contact info"
              summary={details.phone ? "Phone number saved" : "Add a phone or links"}
              open={openSection === "contact"}
              onToggle={setOpenSection}
            >
              <Field label="Phone" hint="Only you can see this. Stored unverified.">
                <Input
                  type="tel"
                  value={details.phone ?? ""}
                  onChange={(event) => updatePersonal({ phone: event.target.value })}
                  aria-describedby="edit-profile-phone-note"
                />
                <p id="edit-profile-phone-note" className="text-xs text-muted-foreground">
                  MindSpool does not send SMS codes yet, so this number is never marked confirmed.
                </p>
              </Field>
              <Field label="Social links" hint="Comma separated URLs">
                <Input
                  value={formatList(details.socialLinks)}
                  placeholder="https://…"
                  onChange={(event) => updatePersonal({ socialLinks: parseList(event.target.value, 20, 2000) })}
                />
              </Field>
              <Field label="Websites, blogs, portfolios" hint="Comma separated URLs">
                <Input
                  value={formatList(details.websiteLinks)}
                  placeholder="https://…"
                  onChange={(event) => updatePersonal({ websiteLinks: parseList(event.target.value, 10, 2000) })}
                />
              </Field>
            </Section>

            <Section
              id="work"
              icon={<Briefcase className="h-4 w-4" />}
              title="Work"
              summary={details.work?.[0]?.title || "Add work experience"}
              open={openSection === "work"}
              onToggle={setOpenSection}
              audience={audienceFor(editedProfile, "work")}
              onAudience={(value) => setAudience("work", value)}
            >
              <RepeatableRows
                rows={details.work ?? []}
                addLabel="Add work experience"
                max={5}
                onChange={(work) => updatePersonal({ work })}
                renderRow={(row, update) => (
                  <>
                    <Input
                      value={row.title}
                      placeholder="Title"
                      onChange={(event) => update({ ...row, title: event.target.value })}
                    />
                    <Input
                      value={row.company ?? ""}
                      placeholder="Company"
                      onChange={(event) => update({ ...row, company: event.target.value })}
                    />
                    <Input
                      value={row.years ?? ""}
                      placeholder="Years (e.g. 2024–present)"
                      onChange={(event) => update({ ...row, years: event.target.value })}
                    />
                  </>
                )}
                createRow={() => ({ title: "", company: "", years: "" })}
              />
            </Section>

            <Section
              id="education"
              icon={<GraduationCap className="h-4 w-4" />}
              title="Education"
              summary={details.education?.[0]?.school || "Add a school or college"}
              open={openSection === "education"}
              onToggle={setOpenSection}
              audience={audienceFor(editedProfile, "education")}
              onAudience={(value) => setAudience("education", value)}
            >
              <RepeatableRows
                rows={details.education ?? []}
                addLabel="Add education"
                max={5}
                onChange={(education) => updatePersonal({ education })}
                renderRow={(row, update) => (
                  <>
                    <Input
                      value={row.school}
                      placeholder="School or college"
                      onChange={(event) => update({ ...row, school: event.target.value })}
                    />
                    <Input
                      value={row.year ?? ""}
                      placeholder="Year"
                      onChange={(event) => update({ ...row, year: event.target.value })}
                    />
                  </>
                )}
                createRow={() => ({ school: "", year: "" })}
              />
            </Section>

            <Section
              id="hobbies"
              icon={<Award className="h-4 w-4" />}
              title="Hobbies"
              summary={formatList(details.hobbies) || "Add hobbies"}
              open={openSection === "hobbies"}
              onToggle={setOpenSection}
              audience={audienceFor(editedProfile, "hobbies")}
              onAudience={(value) => setAudience("hobbies", value)}
            >
              <Field label="Hobbies" hint="Comma separated">
                <Input
                  value={formatList(details.hobbies)}
                  placeholder="Chess, Running, Woodwork"
                  onChange={(event) => updatePersonal({ hobbies: parseList(event.target.value, 20, 40) })}
                />
              </Field>
              <Field label="Pets" hint="Comma separated">
                <Input
                  value={formatList(tags.pets)}
                  onChange={(event) => updateTags({ pets: parseList(event.target.value, 30, 40) })}
                />
              </Field>
              <Field label="Musical instruments" hint="Comma separated">
                <Input
                  value={formatList(tags.instruments)}
                  onChange={(event) => updateTags({ instruments: parseList(event.target.value, 30, 60) })}
                />
              </Field>
            </Section>

            <Section
              id="interests"
              icon={<Music className="h-4 w-4" />}
              title="Interests"
              summary={
                Object.values(details.interests ?? {}).flat().filter(Boolean).slice(0, 3).join(" · ") ||
                "Music, TV shows, movies, games, sport"
              }
              open={openSection === "interests"}
              onToggle={setOpenSection}
              audience={audienceFor(editedProfile, "interests")}
              onAudience={(value) => setAudience("interests", value)}
            >
              {INTEREST_GROUPS.map((group) => (
                <Field key={group.key} label={group.label} hint="Comma separated">
                  <Input
                    value={formatList(details.interests?.[group.key])}
                    onChange={(event) =>
                      updatePersonal({
                        interests: {
                          ...details.interests,
                          [group.key]: parseList(event.target.value, 30, 40),
                        },
                      })
                    }
                  />
                </Field>
              ))}
              <Field label="Movie genres" hint="Legacy field, comma separated">
                <Input
                  value={formatList(tags.movies)}
                  onChange={(event) => updateTags({ movies: parseList(event.target.value, 30, 80) })}
                />
              </Field>
            </Section>

            <Section
              id="offers-needs"
              icon={<Handshake className="h-4 w-4" />}
              title="Offers & Needs"
              summary={
                offersTags.length + needsTags.length > 0
                  ? `${offersTags.length} offered · ${needsTags.length} needed`
                  : "What you can give and what you're looking for"
              }
              open={openSection === "offers-needs"}
              onToggle={setOpenSection}
            >
              <p className="text-xs text-muted-foreground">
                These tags power mutual matches: people whose needs line up with your offers (and the
                other way round) show up in Daily Mutual Matches. Stored as lowercase
                words joined by underscores. Selling something? Add it to what you offer and put
                "customers" in what you need.
              </p>
              <TagInput
                id="edit-profile-offers"
                label="What I can offer / Skills"
                placeholder="math_tutoring, farming…"
                values={offersTags}
                suggestions={OFFER_SUGGESTIONS}
                onChange={(next) => setEditedProfile((prev) => ({ ...prev, offersTags: next }))}
              />
              <TagInput
                id="edit-profile-needs"
                label="What I need / Looking for"
                placeholder="math_help, wholesale_buyer…"
                values={needsTags}
                suggestions={NEED_SUGGESTIONS}
                onChange={(next) => setEditedProfile((prev) => ({ ...prev, needsTags: next }))}
              />
              <TagInput
                id="edit-profile-accessibility"
                label="Accessibility & trust preferences"
                placeholder="wheelchair_accessible, daytime_only…"
                values={accessibilityTags}
                suggestions={ACCESSIBILITY_SUGGESTIONS}
                onChange={(next) =>
                  setEditedProfile((prev) => ({ ...prev, accessibilityTags: next }))
                }
              />
            </Section>

            <Section
              id="travel"
              icon={<MapPin className="h-4 w-4" />}
              title="Travel"
              summary={formatList(details.places) || "Add places"}
              open={openSection === "travel"}
              onToggle={setOpenSection}
              audience={audienceFor(editedProfile, "places")}
              onAudience={(value) => setAudience("places", value)}
            >
              <Field label="Places" hint="Visited or want to visit — comma separated">
                <Input
                  value={formatList(details.places)}
                  placeholder="Nairobi, Zanzibar, Lisbon"
                  onChange={(event) => updatePersonal({ places: parseList(event.target.value, 20, 80) })}
                />
              </Field>
              <Field label="Family" hint="Spouse, parents, children, siblings — comma separated">
                <Input
                  value={formatList(family.spouse ? [family.spouse] : [])}
                  placeholder="Spouse"
                  onChange={(event) => updateFamily({ spouse: event.target.value })}
                />
                <Input
                  className="mt-2"
                  value={formatList(family.siblings)}
                  placeholder="Siblings"
                  onChange={(event) => updateFamily({ siblings: parseList(event.target.value, 30, 120) })}
                />
              </Field>
            </Section>

            <Section
              id="communities"
              icon={<Users className="h-4 w-4" />}
              title="Communities"
              summary={
                joinedCommunities.length > 0
                  ? `${joinedCommunities.length} Circle${joinedCommunities.length === 1 ? "" : "s"}`
                  : "Circles you belong to"
              }
              open={openSection === "communities"}
              onToggle={setOpenSection}
            >
              {joinedCommunities.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  You have not joined a Circle yet. Circles you join appear here.
                </p>
              ) : (
                <ul className="space-y-2">
                  {joinedCommunities.slice(0, 8).map((community) => (
                    <li key={community.id} className="flex items-center justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate font-medium">{community.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {community.role ?? "member"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <Button
                variant="outline"
                size="sm"
                className="mt-1 w-full"
                onClick={() => {
                  onClose();
                  setLocation("/community");
                }}
              >
                Open Circles
              </Button>
            </Section>

            <Section
              id="badges"
              icon={<Award className="h-4 w-4" />}
              title="Badges"
              summary="Earned from missions and contributions"
              open={openSection === "badges"}
              onToggle={setOpenSection}
            >
              <p className="text-sm text-muted-foreground">
                You have not earned any badges yet. Badges are awarded automatically; they cannot be
                self-assigned here.
              </p>
            </Section>
          </div>
        </ScrollArea>

        <DialogFooter className="border-t px-5 py-3">
          <Button variant="outline" onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSave()} disabled={isSaving}>
            {isSaving ? "Saving…" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Section({
  id,
  icon,
  title,
  summary,
  open,
  onToggle,
  audience,
  onAudience,
  children,
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  summary: string;
  open: boolean;
  onToggle: (id: string) => void;
  audience?: ProfileAudience;
  onAudience?: (value: ProfileAudience) => void;
  children: React.ReactNode;
}) {
  return (
    <div>
      <button
        type="button"
        onClick={() => onToggle(open ? "" : id)}
        aria-expanded={open}
        aria-controls={`profile-section-${id}`}
        className="flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-muted/40"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="block truncate text-xs text-muted-foreground">{summary}</span>
        </span>
        {audience ? (
          <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
            {AUDIENCE_LABELS[audience]}
          </span>
        ) : null}
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {open ? (
        <div id={`profile-section-${id}`} className="space-y-3 px-5 pb-5">
          {onAudience ? (
            <div className="flex items-center gap-2">
              <Label htmlFor={`${id}-audience`} className="text-xs">
                Who can see this
              </Label>
              <Select
                value={audience ?? "public"}
                onValueChange={(value) => onAudience(value as ProfileAudience)}
              >
                <SelectTrigger id={`${id}-audience`} className="h-8 w-32 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="public">Public</SelectItem>
                  <SelectItem value="only_me">Only me</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {children}
        </div>
      ) : null}
    </div>
  );
}

function Field({
  label,
  hint,
  audience,
  onAudience,
  children,
}: {
  label: string;
  hint?: string;
  audience?: ProfileAudience;
  onAudience?: (value: ProfileAudience) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs font-medium">{label}</Label>
        <div className="flex items-center gap-2">
          {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
          {audience && onAudience ? (
            <Select value={audience} onValueChange={(value) => onAudience(value as ProfileAudience)}>
              <SelectTrigger className="h-7 w-24 text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="public">Public</SelectItem>
                <SelectItem value="only_me">Only me</SelectItem>
              </SelectContent>
            </Select>
          ) : null}
        </div>
      </div>
      {children}
    </div>
  );
}

function RepeatableRows<T>({
  rows,
  addLabel,
  max,
  createRow,
  onChange,
  renderRow,
}: {
  rows: T[];
  addLabel: string;
  max: number;
  createRow: () => T;
  onChange: (rows: T[]) => void;
  renderRow: (row: T, update: (row: T) => void) => React.ReactNode;
}) {
  return (
    <div className="space-y-3">
      {rows.map((row, index) => (
        <div key={index} className="space-y-2 rounded-lg border border-border/70 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
              Entry {index + 1}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground"
              aria-label={`Remove entry ${index + 1}`}
              onClick={() => onChange(rows.filter((_, position) => position !== index))}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
          {renderRow(row, (next) =>
            onChange(rows.map((candidate, position) => (position === index ? next : candidate))),
          )}
        </div>
      ))}
      {rows.length < max ? (
        <Button variant="outline" size="sm" className="w-full gap-1" onClick={() => onChange([...rows, createRow()])}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {addLabel}
        </Button>
      ) : null}
    </div>
  );
}
