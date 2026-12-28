import { hasComposerUnsavedWork } from "./composer-unsaved-work";
import {
  clearComposerDraft,
  draftHasTextContent,
  loadComposerDraft,
  saveComposerDraft,
  type ComposerDraftFields,
  type StoredComposerDraft,
} from "./composer-draft";
import { lazy, Suspense, useEffect, useRef, useState, useMemo } from "react";
import { Dialog, DialogContent, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CalendarPlus,
  Image as ImageIcon,
  BrainCircuit,
  X,
  CircleHelp,
  MessageSquare,
  PenSquare,
  Search,
  ArrowLeft,
  Info,
  Users,
  MessageCircle,
  Lock,
  StickyNote,
  Code,
  FileText,
  UserPlus,
  Hash,
} from "lucide-react";
import { BrainData, Post, PostEvent, PostType, NoteAttachment, TaggedPersonRef } from "@/lib/types";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { saveBrainGuarded } from "@/lib/brain-freeze";
import { useToast } from "@/hooks/use-toast";
import { triggerHaptic } from "@/lib/device";
import { useAuth } from "@/components/auth/AuthContext";
import { userIdOr, displayNameOr } from "@/lib/user-data";
import { NOTE_BACKGROUNDS, isNoteBackground } from "@/lib/note-backgrounds";
import { describePostPublicationOutcome, getPostSubmissionIdentity, type PostPublicationNotice, type PostPublicationOutcome, type PostSubmissionIdentity } from "@/lib/post-publication";
import { MentionTagTextarea } from "./MentionTagTextarea";
import { useMentionCandidates } from "@/hooks/use-mention-candidates";
import {
  cleanUsernameHandle,
  extractHashtagsFromText,
  MAX_MENTIONS_PER_ITEM,
  MAX_POST_TAGS,
  mergeTags,
  parseTagInputTokens,
  resolveMentionsForContent,
} from "@/lib/tagging";

const WizardModal = lazy(() =>
  import("@/components/WizardModal").then((module) => ({ default: module.WizardModal })),
);

// Room migration (Phase 6): which structured fields each Deposit type shows.
// Additive — the composer only renders these when a depositType is chosen.
const DEPOSIT_TYPE_FIELDS: Record<string, { key: string; label: string; placeholder: string }[]> = {
  procedure: [
    { key: "steps", label: "Steps", placeholder: "Ordered steps to reproduce / execute" },
    { key: "prerequisites", label: "Prerequisites", placeholder: "What must be true first" },
    { key: "owner", label: "Owner", placeholder: "Who runs this procedure" },
  ],
  decision: [
    { key: "rationale", label: "Rationale", placeholder: "Why this decision was made" },
    { key: "alternatives", label: "Alternatives", placeholder: "Options considered" },
    { key: "decidedOn", label: "Decided On", placeholder: "Date or version" },
  ],
  evidence: [
    { key: "source", label: "Source", placeholder: "Where this evidence comes from" },
    { key: "confidence", label: "Confidence", placeholder: "e.g. high / medium / low" },
    { key: "method", label: "Method", placeholder: "How it was gathered" },
  ],
  case: [
    { key: "context", label: "Context", placeholder: "Situation background" },
    { key: "outcome", label: "Outcome", placeholder: "What happened" },
    { key: "lessonsLearned", label: "Lessons Learned", placeholder: "Takeaways" },
  ],
  question: [
    { key: "openQuestion", label: "Open Question", placeholder: "The unresolved question" },
    { key: "hypotheses", label: "Hypotheses", placeholder: "Candidate explanations" },
  ],
  synthesis: [
    {
      key: "synthesizedFrom",
      label: "Synthesized From",
      placeholder: "Deposit IDs or sources combined",
    },
    {
      key: "contradictions",
      label: "Contradictions",
      placeholder: "Points of disagreement to resolve",
    },
  ],
};

export interface CommunityOption {
  id: string;
  name: string;
}

export interface QuestionTarget {
  id: string;
  title: string;
  details?: string;
  authorName?: string;
  authorAvatar?: string;
  communityId?: string;
  communityName?: string;
  createdAt?: number;
  answerCount?: number;
}

interface PostCreatorProps {
  isOpen: boolean;
  onClose: () => void;
  onPostCreated: (post: Post) => Promise<PostPublicationOutcome>;
  communities?: CommunityOption[];
  initialCommunityId?: string;
  postType?: PostType;
  existingQuestions?: QuestionTarget[];
  initialSelectedQuestion?: QuestionTarget | null;
}

// Keep audience selection hidden until connected migration, two-account and
// moderation acceptance are complete. The API defaults all legacy writes private.
const POST_AUDIENCE_UI_RELEASE_APPROVED = false;

export function PostCreator({
  isOpen,
  onClose,
  onPostCreated,
  communities = [],
  initialCommunityId,
  postType: initialPostType = "post",
  existingQuestions = [],
  initialSelectedQuestion = null,
}: PostCreatorProps) {
  // Phase 2: real user identity. Falls back to "me" / "Me" for guest mode
  // so the app still works locally without sign-in.
  const { user } = useAuth();
  const currentUserId = userIdOr(user);
  const currentDisplayName = displayNameOr(user);

  const [postType, setPostType] = useState<PostType>(initialPostType);
  const [content, setContent] = useState("");
  // Submit guard — prevents duplicate posts when the user rapid-clicks
  // the Publish button before the dialog closes. The button is async
  // (creates the post, calls onPostCreated, then handleClose); without
  // this guard, a double-click creates two identical posts.
  const [isPublishing, setIsPublishing] = useState(false);
  // E3: resume banner for the local-only draft (labelled local in the UI).
  const [localDraft, setLocalDraft] = useState<StoredComposerDraft | null>(null);
  const submissionIdentityRef = useRef<PostSubmissionIdentity | null>(null);
  const [publicationNotice, setPublicationNotice] = useState<PostPublicationNotice | null>(null);
  // The last submitted version is persisted locally for every non-published
  // outcome. Closing must preserve that copy and warn only about later edits.
  const [hasDeviceSavedDraft, setHasDeviceSavedDraft] = useState(false);
  const [postTitle, setPostTitle] = useState("");
  const [postTags, setPostTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [taggedPeople, setTaggedPeople] = useState<TaggedPersonRef[]>([]);
  const [isTagPeopleOpen, setIsTagPeopleOpen] = useState(false);
  const [tagPeopleQuery, setTagPeopleQuery] = useState("");
  const [questionDetails, setQuestionDetails] = useState("");
  const [selectedCommunityId, setSelectedCommunityId] = useState("");
  const [audience, setAudience] = useState<"private" | "public" | "circle">("private");
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [attachedBrainId, setAttachedBrainId] = useState<string | null>(null);
  // Edit policy — who can edit this post after it's published.
  // Default "me-only" is the safest choice; the author can always edit
  // their own post regardless. See Post.editPolicy in lib/types.ts.
  const [editPolicy, setEditPolicy] = useState<"public" | "verified-experts" | "me-only">(
    "me-only",
  );

  // Room migration (Phase 6): Typed Deposits. depositType is optional — when
  // "none" the post is a standard post/question/answer/note. depositFields is
  // a free-form key/value map rendered per deposit type.
  const [depositType, setDepositType] = useState<
    "none" | "procedure" | "decision" | "evidence" | "case" | "question" | "synthesis"
  >("none");
  const [depositFields, setDepositFields] = useState<Record<string, string>>({});

  // For answering questions
  const [selectedQuestion, setSelectedQuestion] = useState<QuestionTarget | null>(
    initialSelectedQuestion,
  );
  const [questionSearchQuery, setQuestionSearchQuery] = useState("");
  const [filterCommunity, setFilterCommunity] = useState<string>("all");

  // For event post
  const [isEventMode, setIsEventMode] = useState(false);
  const [eventTitle, setEventTitle] = useState("");
  const [eventDate, setEventDate] = useState("");
  const [eventTime, setEventTime] = useState("");
  const [eventLocation, setEventLocation] = useState("");

  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { people: mentionPeopleCandidates, tags: suggestedHashtags, isSearchingUsers: isSearchingTagPeople } =
    useMentionCandidates({
      mentionQuery: isTagPeopleOpen ? tagPeopleQuery : "",
      tagQuery: tagInput,
    });

  const addTaggedPerson = (person: TaggedPersonRef) => {
    const cleanHandle = cleanUsernameHandle(person.username);
    if (!cleanHandle) return;
    setTaggedPeople((prev) => {
      if (prev.some((item) => cleanUsernameHandle(item.username).toLowerCase() === cleanHandle.toLowerCase())) {
        return prev;
      }
      if (prev.length >= MAX_MENTIONS_PER_ITEM) {
        toast({
          title: "Tag limit reached",
          description: `You can tag up to ${MAX_MENTIONS_PER_ITEM} people per post.`,
          variant: "destructive",
        });
        return prev;
      }
      return [
        ...prev,
        {
          ...(person.id ? { id: person.id } : {}),
          username: cleanHandle,
          displayName: person.displayName?.trim() || cleanHandle,
        },
      ];
    });
  };

  const removeTaggedPerson = (username: string) => {
    const target = cleanUsernameHandle(username).toLowerCase();
    setTaggedPeople((prev) => prev.filter((item) => cleanUsernameHandle(item.username).toLowerCase() !== target));
  };

  const addTagsFromInput = (raw = tagInput) => {
    const parsed = parseTagInputTokens(raw);
    if (parsed.length === 0) {
      setTagInput("");
      return postTags;
    }
    const merged = mergeTags(postTags, parsed);
    if (postTags.length + parsed.length > MAX_POST_TAGS && merged.length >= MAX_POST_TAGS) {
      toast({
        title: "Tag limit reached",
        description: `Use up to ${MAX_POST_TAGS} tags per post.`,
        variant: "destructive",
      });
    }
    setPostTags(merged);
    setTagInput("");
    return merged;
  };

  // Part 2 Task 1: Note attachments (photo/text/html) — inline-visible in feed.
  const [noteAttachments, setNoteAttachments] = useState<NoteAttachment[]>([]);
  const [noteBackground, setNoteBackground] = useState<string>("default");
  const notePhotoInputRef = useRef<HTMLInputElement>(null);
  const addNoteAttachment = (type: "text" | "html") => {
    setNoteAttachments((prev) => [...prev, { type, data: "", caption: "" }]);
  };

  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate modal-open sync of the initialPostType prop + persisted draft storage into editable form state; refactoring to derived state would break draft restore + user editability.
      setPostType(initialPostType);
      if (initialSelectedQuestion) {
        setSelectedQuestion(initialSelectedQuestion);
      }
      if (initialCommunityId) {
        setSelectedCommunityId(initialCommunityId);
      }
    }
  }, [initialCommunityId, initialPostType, initialSelectedQuestion, isOpen]);

  // E3: local-only draft autosave (debounced). Text fields only — media blobs
  // and note attachments are never persisted (composer-draft.ts). Only runs
  // while the composer is open, so closing after reset() never deletes the
  // saved draft; manually emptying the composer clears it.
  const draftFields: ComposerDraftFields = useMemo(
    () => ({
      postType,
      content,
      title: postTitle,
      tags: postTags,
      tagInput,
      details: questionDetails,
      audience,
      communityId: selectedCommunityId,
      brainId: attachedBrainId,
      question: selectedQuestion,
      editPolicy,
      depositType,
      depositFields,
      isEventMode,
      eventTitle,
      eventDate,
      eventTime,
      eventLocation,
    }),
    [postType, content, postTitle, postTags, tagInput, questionDetails, audience, selectedCommunityId, attachedBrainId, selectedQuestion, editPolicy, depositType, depositFields, isEventMode, eventTitle, eventDate, eventTime, eventLocation],
  );

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => {
      if (hasComposerUnsavedWork({
        content, title: postTitle, tags: postTags, details: questionDetails,
        media: mediaUrls, noteAttachments, brainId: attachedBrainId, isEventMode,
        eventTitle, eventDate, eventTime, eventLocation, depositType, depositFields,
        pendingTag: tagInput, communityId: selectedCommunityId,
        questionId: selectedQuestion?.id, editPolicy, audience,
      })) {
        if (draftHasTextContent(draftFields)) {
          saveComposerDraft(draftFields, { media: mediaUrls.length, noteAttachments: noteAttachments.length });
        }
      } else {
        clearComposerDraft();
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [isOpen, draftFields, mediaUrls, noteAttachments, content, postTitle, postTags, questionDetails, attachedBrainId, isEventMode, eventTitle, eventDate, eventTime, eventLocation, depositType, depositFields, tagInput, selectedCommunityId, selectedQuestion, editPolicy, audience]);

  // Load the resume banner whenever the composer opens.
  useEffect(() => {
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate modal-open sync of labelled-local draft storage into banner state.
      setLocalDraft(loadComposerDraft());
    } else {
      setLocalDraft(null);
    }
  }, [isOpen]);

  const resumeLocalDraft = () => {
    if (!localDraft) return;
    const f = localDraft.fields;
    setPostType(f.postType as PostType);
    setContent(f.content);
    setPostTitle(f.title);
    setPostTags(f.tags);
    setTagInput(f.tagInput);
    setQuestionDetails(f.details);
    setAudience(f.audience as "private" | "public" | "circle");
    setSelectedCommunityId(f.communityId);
    setAttachedBrainId(f.brainId);
    setSelectedQuestion((f.question as QuestionTarget | null) ?? null);
    setEditPolicy(f.editPolicy as "public" | "verified-experts" | "me-only");
    setDepositType(f.depositType as typeof depositType);
    setDepositFields(f.depositFields);
    setIsEventMode(f.isEventMode);
    setEventTitle(f.eventTitle);
    setEventDate(f.eventDate);
    setEventTime(f.eventTime);
    setEventLocation(f.eventLocation);
    setLocalDraft(null);
  };

  const discardLocalDraft = () => {
    clearComposerDraft();
    setLocalDraft(null);
  };

  // The "Answer" browse stage lists only questions that really exist in the
  // reader's feed. It used to merge in a hard-coded bank of fake questions with
  // invented authors, Circles and answer counts; those are gone, so an empty
  // feed shows the honest empty state instead of borrowed questions.
  const filteredQuestions = useMemo(() => {
    return existingQuestions.filter((q) => {
      const matchesSearch =
        !questionSearchQuery.trim() ||
        (q.title || "").toLowerCase().includes((questionSearchQuery || "").toLowerCase()) ||
        (q.details &&
          q.details.toLowerCase().includes((questionSearchQuery || "").toLowerCase())) ||
        (q.communityName &&
          q.communityName.toLowerCase().includes((questionSearchQuery || "").toLowerCase()));

      const matchesCommunity =
        filterCommunity === "all" ||
        (q.communityName &&
          q.communityName.toLowerCase().includes(filterCommunity.toLowerCase())) ||
        (q.communityId && q.communityId === filterCommunity);

      return matchesSearch && matchesCommunity;
    });
  }, [existingQuestions, questionSearchQuery, filterCommunity]);

  const reset = () => {
    setHasDeviceSavedDraft(false);
    setPublicationNotice(null);
    setContent("");
    setPostTitle("");
    setPostTags([]);
    setTagInput("");
    setTaggedPeople([]);
    setIsTagPeopleOpen(false);
    setTagPeopleQuery("");
    setQuestionDetails("");
    setSelectedCommunityId("");
    setAudience("private");
    setPostType("post");
    setMediaUrls([]);
    setNoteAttachments([]);
    setNoteBackground("default");
    setAttachedBrainId(null);
    setSelectedQuestion(null);
    setQuestionSearchQuery("");
    setFilterCommunity("all");
    setIsEventMode(false);
    setEventTitle("");
    setEventDate("");
    setEventTime("");
    setEventLocation("");
    setDepositType("none");
    setDepositFields({});
  };

  const handleClose = () => {
    const hasUnsavedContent = hasComposerUnsavedWork({
      content,
      title: postTitle,
      tags: postTags,
      details: questionDetails,
      media: mediaUrls,
      noteAttachments,
      brainId: attachedBrainId,
      isEventMode,
      eventTitle,
      eventDate,
      eventTime,
      eventLocation,
      depositType,
      depositFields,
      pendingTag: tagInput,
      communityId: selectedCommunityId,
      questionId: selectedQuestion?.id,
      editPolicy,
      audience,
    });
    const textDraftKept = hasUnsavedContent && draftHasTextContent(draftFields);
    const attachmentsAtRisk = mediaUrls.length > 0 || noteAttachments.length > 0;
    const closeWarning = hasDeviceSavedDraft
      ? "Your last submitted version is saved on this device. Closing keeps that saved version and discards any later edits. Continue?"
      : textDraftKept
        ? attachmentsAtRisk
          ? "Your text draft is saved locally on this device. Attachments are not kept in the local draft and will be lost. Close anyway?"
          : "Your draft is saved locally on this device and can be resumed next time you open the composer. Close anyway?"
        : "Discard this unsaved post? Attachments are not kept in the local draft and will be lost.";
    if (hasUnsavedContent && !isPublishing && !window.confirm(closeWarning)) return;
    setIsWizardOpen(false);
    setIsPublishing(false); // reset the submit guard for the next open
    reset();
    onClose();
  };

  // Room migration (Phase 6): build the Deposit payload from the composer
  // state. Returns undefined when no depositType is selected, so standard
  // posts are unaffected. Only non-empty fields are included.
  const buildDeposit = ():
    Pick<Post, "depositType" | "depositFields" | "provenance"> | undefined => {
    if (depositType === "none") return undefined;
    const fields: Record<string, string> = {};
    for (const f of DEPOSIT_TYPE_FIELDS[depositType] ?? []) {
      const v = (depositFields[f.key] ?? "").trim();
      if (v) fields[f.key] = v;
    }
    return {
      depositType,
      depositFields: fields,
      provenance: { author: currentDisplayName, version: 1, validationStatus: "unverified" },
    };
  };

  const buildEvent = (): PostEvent | undefined | null => {
    if (!isEventMode) return undefined;

    if (!eventTitle.trim() || !eventDate || !eventTime) {
      toast({
        title: "Complete the event details",
        description: "Add an event title, date, and start time before publishing.",
        variant: "destructive",
      });
      return null;
    }

    const startsAt = new Date(`${eventDate}T${eventTime}`).getTime();
    if (Number.isNaN(startsAt)) {
      toast({
        title: "Invalid event date",
        description: "Choose a valid date and start time for the event.",
        variant: "destructive",
      });
      return null;
    }

    return {
      title: eventTitle.trim(),
      startsAt,
      location: eventLocation.trim() || undefined,
    };
  };

  const submitPost = async (post: Post) => {
    if (audience === "circle" && !post.communityId) {
      toast({
        title: "Choose a Circle",
        description: "Select a Circle before publishing to a Circle.",
        variant: "destructive",
      });
      return;
    }
    setIsPublishing(true);
    try {
      // Retries of an unchanged draft reuse the same idempotency key. If
      // the first response was lost after a server commit, an exact retry
      // cannot create a second post.
      const submissionIdentity = getPostSubmissionIdentity(post, submissionIdentityRef.current);
      submissionIdentityRef.current = submissionIdentity;
      const outcome = await onPostCreated({ ...post, id: submissionIdentity.id });
      const notice = describePostPublicationOutcome(outcome);
      setPublicationNotice(notice);
      toast({ ...notice });

      // Every returned non-published outcome has a durable device-local copy.
      // Keep the editor open for uncertain/rejected sends, while closing cleanly
      // when local-only persistence is the expected behavior on this build.
      if (outcome.status !== "published") {
        setHasDeviceSavedDraft(true);
        const isExpectedLocalSave =
          outcome.status === "saved-locally" &&
          (outcome.reason === "local-only-build" ||
            outcome.reason === "guest-session" ||
            outcome.reason === "shared-posts-disabled");
        if (isExpectedLocalSave) {
          submissionIdentityRef.current = null;
          setPublicationNotice(null);
          clearComposerDraft();
          setIsWizardOpen(false);
          reset();
          onClose();
        }
        return;
      }

      submissionIdentityRef.current = null;
      setPublicationNotice(null);
      // E3: the local composer draft is cleared only once the post is live.
      clearComposerDraft();
      setIsWizardOpen(false);
      reset();
      onClose();
    } catch {
      // Keep the editor open on local-storage or unexpected mutation errors.
      toast({
        title: "Could not save",
        description: "Keep this editor open and try again; local storage may be unavailable.",
        variant: "destructive",
      });
    } finally {
      setIsPublishing(false);
    }
  };

  const handlePublish = () => {
    // Submit guard — prevents duplicate posts on rapid double-click.
    // The button is disabled while isPublishing is true, but this guard
    // also catches programmatic calls and keyboard Enter spam.
    if (isPublishing) return;
    const trimmedContent = content.trim();
    const committedTags = addTagsFromInput(tagInput);
    // Phase 6: resolve the Deposit payload once for all post branches.
    const deposit = buildDeposit();

    if (postType === "question") {
      if (!trimmedContent) {
        toast({
          title: "Question is required",
          description: "Please enter your question before asking.",
          variant: "destructive",
        });
        return;
      }

      const community = communities.find((c) => c.id === selectedCommunityId);
      const questionCorpus = [trimmedContent, questionDetails.trim()].filter(Boolean).join("\n");
      const resolvedTags = mergeTags(committedTags, extractHashtagsFromText(questionCorpus));
      const resolvedMentions = resolveMentionsForContent(
        questionCorpus,
        taggedPeople,
        mentionPeopleCandidates,
      );
      const newPost: Post = {
        id: crypto.randomUUID(),
        userId: currentUserId,
        authorName: currentDisplayName,
        topicId: "general",
        tags: resolvedTags.length > 0 ? resolvedTags : undefined,
        mentions: resolvedMentions.length > 0 ? resolvedMentions : undefined,
        content: trimmedContent,
        audience,
        postType: "question",
        questionDetails: questionDetails.trim() || undefined,
        communityId: community?.id || undefined,
        communityName: community?.name || undefined,
        mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
        brainId: attachedBrainId || undefined,
        editPolicy,
        reactions: { upvote: 0, downvote: 0 },
        commentCount: 0,
        createdAt: Date.now(),
        ...(deposit ?? {}),
      };

      triggerHaptic("success");
      void submitPost(newPost);
      return;
    }

    if (postType === "answer") {
      if (!trimmedContent) {
        toast({
          title: "Answer content required",
          description: "Please write your answer before submitting.",
          variant: "destructive",
        });
        return;
      }

      const selectedCommunity = communities.find((c) => c.id === selectedCommunityId);
      const resolvedTags = mergeTags(committedTags, extractHashtagsFromText(trimmedContent));
      const resolvedMentions = resolveMentionsForContent(
        trimmedContent,
        taggedPeople,
        mentionPeopleCandidates,
      );
      const newPost: Post = {
        id: crypto.randomUUID(),
        userId: currentUserId,
        authorName: currentDisplayName,
        topicId: "general",
        tags: resolvedTags.length > 0 ? resolvedTags : undefined,
        mentions: resolvedMentions.length > 0 ? resolvedMentions : undefined,
        content: trimmedContent,
        audience,
        postType: "answer",
        answeredPostId: selectedQuestion?.id,
        answeredQuestionTitle: selectedQuestion?.title,
        answeredQuestionAuthor: selectedQuestion?.authorName,
        communityId: selectedQuestion?.communityId || selectedCommunity?.id || undefined,
        communityName: selectedQuestion?.communityName || selectedCommunity?.name || undefined,
        mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
        brainId: attachedBrainId || undefined,
        editPolicy,
        reactions: { upvote: 0, downvote: 0 },
        commentCount: 0,
        createdAt: Date.now(),
        ...(deposit ?? {}),
      };

      triggerHaptic("success");
      void submitPost(newPost);
      return;
    }

    // Part 2 Task 1: Note post type — requires at least one attachment.
    if (postType === "note") {
      const validAttachments = noteAttachments.filter((a) => a.data.trim() !== "");
      if (validAttachments.length === 0) {
        toast({
          title: "Note content required",
          description: "Add at least one photo, text, or HTML attachment.",
          variant: "destructive",
        });
        return;
      }
      const community = communities.find((item) => item.id === selectedCommunityId);
      const noteCorpus = [
        trimmedContent,
        ...validAttachments
          .filter((a) => a.type === "text")
          .map((a) => `${a.data}\n${a.caption ?? ""}`),
      ]
        .filter(Boolean)
        .join("\n");
      const resolvedTags = mergeTags(committedTags, extractHashtagsFromText(noteCorpus));
      const resolvedMentions = resolveMentionsForContent(
        noteCorpus,
        taggedPeople,
        mentionPeopleCandidates,
      );
      const newPost: Post = {
        id: crypto.randomUUID(),
        userId: currentUserId,
        authorName: currentDisplayName,
        topicId: "general",
        tags: resolvedTags.length > 0 ? resolvedTags : undefined,
        mentions: resolvedMentions.length > 0 ? resolvedMentions : undefined,
        communityId: community?.id || undefined,
        communityName: community?.name || undefined,
        content: trimmedContent || "Note",
        audience,
        postType: "note",
        noteAttachments: validAttachments,
        noteBackground: isNoteBackground(noteBackground) ? noteBackground : undefined,
        reactions: { upvote: 0, downvote: 0 },
        commentCount: 0,
        createdAt: Date.now(),
      };
      triggerHaptic("success");
      void submitPost(newPost);
      return;
    }

    // Standard Post Mode
    const event = buildEvent();
    if (isEventMode && !event) return;

    if (!trimmedContent && !isEventMode) {
      toast({
        title: "Post content required",
        description: "Please enter what is on your mind.",
        variant: "destructive",
      });
      return;
    }

    const postCorpus = [postTitle.trim(), trimmedContent].filter(Boolean).join("\n");
    const resolvedTags = mergeTags(committedTags, extractHashtagsFromText(postCorpus));
    const resolvedMentions = resolveMentionsForContent(
      postCorpus,
      taggedPeople,
      mentionPeopleCandidates,
    );
    if (resolvedTags.length > 10 || resolvedTags.some((tag) => !tag.trim() || tag.trim().length > 40)) {
      toast({
        title: "Check your tags",
        description: "Use up to 10 tags, each no more than 40 characters.",
        variant: "destructive",
      });
      return;
    }
    const community = communities.find((c) => c.id === selectedCommunityId);
    const newPost: Post = {
      id: crypto.randomUUID(),
      userId: currentUserId,
      authorName: currentDisplayName,
      topicId: "general",
      title: postTitle.trim() || undefined,
      tags: resolvedTags.length > 0 ? resolvedTags : undefined,
      mentions: resolvedMentions.length > 0 ? resolvedMentions : undefined,
      content: trimmedContent || (event ? `Join us for ${event.title}.` : ""),
      audience,
      postType: "post",
      ...(event ? { event } : {}),
      communityId: community?.id || undefined,
      communityName: community?.name || undefined,
      mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
      brainId: attachedBrainId || undefined,
      editPolicy,
      reactions: { upvote: 0, downvote: 0 },
      commentCount: 0,
      createdAt: Date.now(),
      ...(deposit ?? {}),
    };

    triggerHaptic("success");
    void submitPost(newPost);
  };

  const handleBrainSave = async (data: BrainData) => {
    try {
      const ownerId = user?.uid ?? user?.id;
      if (!ownerId) throw new Error("Sign in or continue as a guest before attaching a brain.");
      const ownedBrain = { ...data.brain, localOwnerId: ownerId };
      await saveBrainGuarded(ownedBrain, data.nodes, ownerId);
      setAttachedBrainId(data.brain.id);
      setIsWizardOpen(false);
      toast({
        title: "Brain Attached",
        description: `"${data.brain.title}" is saved on this device. The attachment must be confirmed public before publishing.`,
      });
    } catch (error) {
      toast({
        title: "Couldn't attach brain",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
      throw error; // Keep the wizard open rather than reporting a failed save as success.
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files) return;

    if (mediaUrls.length + files.length > 4) {
      toast({
        title: "Limit reached",
        description: "You can attach up to 4 images max.",
        variant: "destructive",
      });
      return;
    }

    Array.from(files).forEach((file) => {
      if (file.size > 5 * 1024 * 1024) {
        toast({
          title: "File too large",
          description: `${file.name} is larger than 5MB.`,
          variant: "destructive",
        });
        return;
      }

      const reader = new FileReader();
      reader.onload = (loadEvent) => {
        const result = loadEvent.target?.result;
        if (typeof result === "string") {
          setMediaUrls((previousUrls) => [...previousUrls, result]);
        }
      };
      reader.onerror = () => {
        toast({
          title: "Couldn't read image",
          description: `Could not load ${file.name}. Try another image file.`,
          variant: "destructive",
        });
      };
      reader.readAsDataURL(file);
    });

    event.target.value = "";
  };

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => !open && !isPublishing && handleClose()}>
        <DialogContent
          id="q-and-a-post-creator-dialog"
          className="max-w-2xl max-h-[92vh] flex flex-col bg-card border-border/50 sm:rounded-[20px] p-0 overflow-hidden shadow-2xl"
        >
          {/* E3: labelled-local draft resume banner. */}
          {localDraft && (
            <div className="border-b border-border/50 bg-sky-500/10 px-6 py-2.5 text-xs flex flex-wrap items-center gap-2">
              <span className="text-foreground">
                Draft saved on this device {new Date(localDraft.savedAt).toLocaleString()}.
                {(localDraft.omitted.media > 0 || localDraft.omitted.noteAttachments > 0) &&
                  " Attachments aren't kept in the local draft."}
              </span>
              <span className="ml-auto flex gap-2">
                <Button size="sm" variant="outline" onClick={resumeLocalDraft}>Resume</Button>
                <Button size="sm" variant="ghost" onClick={discardLocalDraft}>Discard</Button>
              </span>
            </div>
          )}
          {/* Top Quora/Reddit Segmented Navigation Bar */}
          <div className="border-b border-border/50 bg-muted/20 px-6 pt-4 pb-3">
            <div className="flex items-center justify-between gap-2 mb-3">
              <DialogTitle className="text-base sm:text-lg font-bold text-foreground tracking-tight flex items-center gap-2">
                {postType === "question" && (
                  <>
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                      <CircleHelp className="w-4 h-4" />
                    </span>
                    Ask the Community
                  </>
                )}
                {postType === "answer" && (
                  <>
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400">
                      <MessageSquare className="w-4 h-4" />
                    </span>
                    Answer Questions
                  </>
                )}
                {postType === "post" && (
                  <>
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/15 text-primary">
                      <PenSquare className="w-4 h-4" />
                    </span>
                    Create a Post
                  </>
                )}
                {postType === "note" && (
                  <>
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      <StickyNote className="w-4 h-4" />
                    </span>
                    Create a Note
                  </>
                )}
              </DialogTitle>
            </div>

            {/* Reddit/Quora style Switcher Tabs */}
            <div
              id="post-creator-tabs"
              className="grid grid-cols-4 gap-1 bg-muted/40 p-1 rounded-xl border border-border/40"
            >
              <button
                type="button"
                id="tab-create-post"
                onClick={() => {
                  triggerHaptic("selection");
                  setPostType("post");
                }}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                  postType === "post"
                    ? "bg-background text-foreground shadow-sm border border-border/40"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/30"
                }`}
              >
                <PenSquare className="w-4 h-4 text-primary" />
                <span>Post</span>
              </button>

              <button
                type="button"
                id="tab-ask-question"
                onClick={() => {
                  triggerHaptic("selection");
                  setPostType("question");
                }}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                  postType === "question"
                    ? "bg-background text-foreground shadow-sm border border-border/40"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/30"
                }`}
              >
                <CircleHelp className="w-4 h-4 text-amber-500" />
                <span>Question</span>
              </button>

              <button
                type="button"
                id="tab-answer-questions"
                onClick={() => {
                  triggerHaptic("selection");
                  setPostType("answer");
                }}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                  postType === "answer"
                    ? "bg-background text-foreground shadow-sm border border-border/40"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/30"
                }`}
              >
                <MessageSquare className="w-4 h-4 text-sky-500" />
                <span>Answer</span>
              </button>

              {/* Part 2 Task 1: Note post type — inline-visible photo/text/html */}
              <button
                type="button"
                id="tab-create-note"
                onClick={() => {
                  triggerHaptic("selection");
                  setPostType("note");
                }}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer ${
                  postType === "note"
                    ? "bg-background text-foreground shadow-sm border border-border/40"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/30"
                }`}
              >
                <StickyNote className="w-4 h-4 text-emerald-500" />
                <span>Note</span>
              </button>
            </div>
          </div>

          {/* Audience is explicit and private by default. Circle membership is rechecked server-side. */}
          {POST_AUDIENCE_UI_RELEASE_APPROVED && (
            <div className="flex flex-col gap-2 border-b border-border/40 px-6 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <Label
                  htmlFor="post-audience"
                  className="text-xs font-semibold text-muted-foreground"
                >
                  Who can see this?
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  New posts start private. Public and Circle posts wait for moderation.
                </p>
              </div>
              <Select
                value={audience}
                onValueChange={(value) => setAudience(value as "private" | "public" | "circle")}
              >
                <SelectTrigger id="post-audience" className="h-9 w-full rounded-xl sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="private">
                    <span className="flex items-center gap-2">
                      <Lock className="h-3.5 w-3.5" /> Private — only me
                    </span>
                  </SelectItem>
                  <SelectItem value="public">
                    <span className="flex items-center gap-2">
                      <Users className="h-3.5 w-3.5" /> Public
                    </span>
                  </SelectItem>
                  <SelectItem value="circle">
                    <span className="flex items-center gap-2">
                      <Users className="h-3.5 w-3.5" /> Circle members
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {publicationNotice && (
            <div
              role="status"
              aria-live="polite"
              className={`mx-6 mt-3 rounded-xl border px-4 py-3 text-sm ${publicationNotice.variant === "destructive" ? "border-destructive/40 bg-destructive/5 text-foreground" : "border-primary/30 bg-primary/5 text-foreground"}`}
            >
              <p className="font-semibold">{publicationNotice.title}</p>
              <p className="mt-1 text-muted-foreground">{publicationNotice.description}</p>
            </div>
          )}

          {/* Main Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
            {/* ======================================================== */}
            {/* 1. QUESTION FORMAT (Quora / Reddit Style)                 */}
            {/* ======================================================== */}
            {postType === "question" && (
              <div
                id="question-format-section"
                className="space-y-4 animate-in fade-in duration-200"
              >
                {/* Quora-style Tips Box */}
                <div className="flex items-start gap-3 p-3.5 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs text-amber-900 dark:text-amber-200">
                  <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Tips for getting insightful answers:</p>
                    <p className="text-amber-800/90 dark:text-amber-300/90">
                      Start with &ldquo;What&rdquo;, &ldquo;How&rdquo;, or &ldquo;Why&rdquo; • Make
                      your question specific and clear • Add context or background details below.
                    </p>
                  </div>
                </div>

                {/* Questions are published into a Circle; legacy topic IDs stay internal for older feed records. */}
                <div className="space-y-1.5 max-w-md">
                  <Label
                    htmlFor="question-community"
                    className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5"
                  >
                    <Users className="w-3.5 h-3.5" /> Target Circle
                  </Label>
                  <Select
                    value={selectedCommunityId || "general"}
                    onValueChange={(val) => setSelectedCommunityId(val === "general" ? "" : val)}
                  >
                    <SelectTrigger
                      id="question-community"
                      className="h-9 text-xs rounded-xl border-border/60 bg-muted/20"
                    >
                      <SelectValue placeholder="Select a Circle" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general">🌍 General Feed</SelectItem>
                      {communities.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          c/{c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p role="status" className="mt-1.5 text-[11px] text-muted-foreground">
                    Shared Circle delivery is paused while cross-account membership and post access
                    are verified. This selection is currently a local label.
                  </p>
                </div>

                {/* Question Title Input */}
                <div className="space-y-1.5">
                  <Label
                    htmlFor="question-title-input"
                    className="text-xs font-semibold text-foreground flex items-center justify-between"
                  >
                    <span>Question Prompt *</span>
                    <span className="text-muted-foreground font-normal text-[11px]">
                      {content.length}/300
                    </span>
                  </Label>
                  <MentionTagTextarea
                    id="question-title-input"
                    value={content}
                    onChangeValue={(next) => setContent(next.slice(0, 300))}
                    onMentionSelected={addTaggedPerson}
                    onHashtagSelected={(tag) => setPostTags((prev) => mergeTags(prev, [tag]))}
                    placeholder="Start your question with 'What', 'How', 'Why', etc. Use @person or #tag"
                    className="min-h-[90px] text-base font-medium resize-none rounded-xl border-border/60 bg-background focus-visible:ring-1 focus-visible:ring-amber-500/50 p-3 leading-relaxed"
                    autoFocus
                  />
                </div>

                {/* Optional Question Context / Details */}
                <div className="space-y-1.5">
                  <Label
                    htmlFor="question-details-input"
                    className="text-xs font-semibold text-muted-foreground"
                  >
                    Additional Context or Details (Optional)
                  </Label>
                  <MentionTagTextarea
                    id="question-details-input"
                    value={questionDetails}
                    onChangeValue={setQuestionDetails}
                    onMentionSelected={addTaggedPerson}
                    onHashtagSelected={(tag) => setPostTags((prev) => mergeTags(prev, [tag]))}
                    placeholder="Provide any background info, code snippets, constraints, or what solutions you have already tried..."
                    className="min-h-[100px] text-sm resize-none rounded-xl border-border/50 bg-muted/15 focus-visible:ring-1 focus-visible:ring-amber-500/50 p-3"
                  />
                </div>

                {/* Attachments Section */}
                <div className="pt-2 border-t border-border/40 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full text-xs h-8 border-border/60 hover:bg-amber-500/10 hover:text-amber-600 gap-1.5"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      Add Image
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={`rounded-full text-xs h-8 border-border/60 gap-1.5 ${
                        attachedBrainId
                          ? "bg-primary/15 text-primary border-primary/30"
                          : "hover:bg-primary/10 hover:text-primary"
                      }`}
                      onClick={() => setIsWizardOpen(true)}
                    >
                      <BrainCircuit className="w-3.5 h-3.5" />
                      {attachedBrainId ? "Brain Attached" : "Attach Decision Brain"}
                    </Button>
                    {/* Edit-policy selector — who can edit this post after publish.
                        Defaults to "me-only" (safest). The author can always edit
                        their own post regardless of this setting. */}
                    <Select
                      value={editPolicy}
                      onValueChange={(v) => setEditPolicy(v as typeof editPolicy)}
                    >
                      <SelectTrigger className="rounded-full text-xs h-8 border-border/60 gap-1.5 w-auto min-w-[150px]">
                        <Lock className="w-3.5 h-3.5 text-muted-foreground" />
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="me-only">
                          <div className="flex flex-col">
                            <span className="text-sm font-medium">Me only</span>
                            <span className="text-[10px] text-muted-foreground">
                              Only you can edit this post
                            </span>
                          </div>
                        </SelectItem>
                        <SelectItem value="verified-experts">
                          <div className="flex flex-col">
                            <span className="text-sm font-medium">Expert proposals</span>
                            <span className="text-[10px] text-muted-foreground">
                              Expert proposals (review availability varies)
                            </span>
                          </div>
                        </SelectItem>
                        <SelectItem value="public">
                          <div className="flex flex-col">
                            <span className="text-sm font-medium">Public</span>
                            <span className="text-[10px] text-muted-foreground">
                              Anyone can propose edits (moderated)
                            </span>
                          </div>
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Room migration (Phase 6): Typed Deposit selector. Additive —
                    when set to "none" the post is a standard post. Per-type
                    structured fields appear below when a type is chosen. */}
                <div className="p-3 rounded-xl border border-border/60 bg-muted/20 space-y-3">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm font-medium">Deposit type (optional)</Label>
                    <Select
                      value={depositType}
                      onValueChange={(v) => {
                        setDepositType(v as typeof depositType);
                        setDepositFields({});
                      }}
                    >
                      <SelectTrigger className="rounded-full text-xs h-8 border-border/60 gap-1.5 w-auto min-w-[150px]">
                        <SelectValue placeholder="None — standard post" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None — standard post</SelectItem>
                        <SelectItem value="procedure">Procedure</SelectItem>
                        <SelectItem value="decision">Decision</SelectItem>
                        <SelectItem value="evidence">Evidence</SelectItem>
                        <SelectItem value="case">Case</SelectItem>
                        <SelectItem value="question">Question</SelectItem>
                        <SelectItem value="synthesis">Synthesis</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {depositType !== "none" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {(DEPOSIT_TYPE_FIELDS[depositType] ?? []).map((f) => (
                        <div key={f.key} className="space-y-1">
                          <Label className="text-xs text-muted-foreground">{f.label}</Label>
                          <Input
                            value={depositFields[f.key] ?? ""}
                            onChange={(e) =>
                              setDepositFields((prev) => ({ ...prev, [f.key]: e.target.value }))
                            }
                            placeholder={f.placeholder}
                            className="h-8 text-sm"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Preview attached media or brain */}
                {attachedBrainId && (
                  <div className="p-3 rounded-xl border border-primary/30 bg-primary/5 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-7 h-7 rounded-lg bg-primary/15 flex items-center justify-center text-primary">
                        <BrainCircuit className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-foreground">
                          Interactive Decision Brain Attached
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Readers can simulate logic branches.
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remove attached brain"
                      className="h-6 w-6 text-muted-foreground hover:text-destructive"
                      onClick={() => setAttachedBrainId(null)}
                    >
                      <X className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                )}

                {mediaUrls.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {mediaUrls.map((url, index) => (
                      <div
                        key={index}
                        className="relative group rounded-xl overflow-hidden aspect-video border border-border/50"
                      >
                        <img
                          src={url}
                          alt="Attached"
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                        <Button
                          variant="destructive"
                          size="icon"
                          aria-label="Remove image"
                          className="absolute top-1 right-1 h-5 w-5 opacity-80 group-hover:opacity-100 transition-opacity rounded-full"
                          onClick={() => setMediaUrls((urls) => urls.filter((_, i) => i !== index))}
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ======================================================== */}
            {/* 2. ANSWER FORMAT (Quora Question Picker & Composer)       */}
            {/* ======================================================== */}
            {postType === "answer" && (
              <div id="answer-format-section" className="space-y-4 animate-in fade-in duration-200">
                {!selectedQuestion ? (
                  /* Stage A: Browse and Select a Question from Communities */
                  <div className="space-y-3.5">
                    <div className="flex flex-col gap-1">
                      <h3 className="text-sm sm:text-base font-bold text-foreground">
                        Questions for you to answer
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Select a question from your communities to share your insights, reasoning,
                        or mental models.
                      </p>
                    </div>

                    {/* Search & Community filter bar */}
                    <div className="space-y-2">
                      <div className="relative">
                        <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input
                          id="search-questions-input"
                          value={questionSearchQuery}
                          onChange={(e) => setQuestionSearchQuery(e.target.value)}
                          placeholder="Search questions or Circles..."
                          className="pl-9 h-9 text-xs bg-muted/20 border-border/60 rounded-xl"
                        />
                      </div>

                      {/* Filter Chips */}
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                        <Button
                          type="button"
                          variant={filterCommunity === "all" ? "default" : "outline"}
                          size="sm"
                          className="rounded-full h-6 text-[11px] px-2.5 shrink-0 border-border/60"
                          onClick={() => setFilterCommunity("all")}
                        >
                          All Communities
                        </Button>
                        {communities.map((c) => (
                          <Button
                            key={c.id}
                            type="button"
                            variant={filterCommunity === c.name ? "default" : "outline"}
                            size="sm"
                            className="rounded-full h-6 text-[11px] px-2.5 shrink-0 border-border/60"
                            onClick={() => setFilterCommunity(c.name)}
                          >
                            c/{c.name}
                          </Button>
                        ))}
                      </div>
                    </div>

                    {/* Question List Cards (Reddit/Quora style) */}
                    <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                      {filteredQuestions.length === 0 ? (
                        <div className="text-center py-8 px-4 border border-dashed border-border/60 rounded-2xl space-y-2">
                          <CircleHelp className="w-8 h-8 text-muted-foreground mx-auto" />
                          <p className="text-sm font-semibold text-foreground">
                            {existingQuestions.length === 0
                              ? "No questions to answer yet"
                              : "No questions match that search"}
                          </p>
                          <p className="text-xs text-muted-foreground max-w-xs mx-auto">
                            {existingQuestions.length === 0
                              ? "Questions appear here once someone in your feed asks one. Ask the first one yourself."
                              : "Try a different search or Circle, or ask a question of your own."}
                          </p>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="rounded-full text-xs mt-2"
                            onClick={() => setPostType("question")}
                          >
                            Ask a Question
                          </Button>
                        </div>
                      ) : (
                        filteredQuestions.map((q) => (
                          <button
                            key={q.id}
                            type="button"
                            id={`question-card-${q.id}`}
                            aria-label={`Answer ${q.title}`}
                            onClick={() => {
                              triggerHaptic("light");
                              setSelectedQuestion(q);
                            }}
                            className="w-full group p-3.5 rounded-2xl border border-border/60 bg-muted/15 hover:bg-muted/30 hover:border-sky-500/40 transition-all cursor-pointer space-y-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {q.communityName && (
                                  <Badge
                                    variant="secondary"
                                    className="bg-sky-500/10 text-sky-600 dark:text-sky-400 border-none text-[10px] font-semibold h-4.5 px-2 rounded-full"
                                  >
                                    c/{q.communityName}
                                  </Badge>
                                )}
                                <span className="text-[11px] text-muted-foreground/60">
                                  • Asked by {q.authorName || "Community Member"}
                                </span>
                              </div>
                              <span className="text-[10px] text-muted-foreground flex items-center gap-1 shrink-0">
                                <MessageCircle className="w-3 h-3" />
                                {q.answerCount ? `${q.answerCount} answers` : "No answers yet"}
                              </span>
                            </div>

                            <h4 className="font-semibold text-sm sm:text-[15px] text-foreground leading-snug group-hover:text-sky-500 transition-colors">
                              {q.title}
                            </h4>

                            {q.details && (
                              <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                                {q.details}
                              </p>
                            )}

                            <div className="flex items-center justify-between pt-1">
                              <span className="text-[11px] font-medium text-sky-600 dark:text-sky-400 group-hover:underline flex items-center gap-1">
                                <MessageSquare className="w-3 h-3" /> Write Answer
                              </span>
                              <span className="inline-flex items-center justify-center h-6 px-2.5 rounded-full text-xs font-semibold text-sky-600 bg-sky-500/10 group-hover:bg-sky-500 group-hover:text-white transition-all">
                                Answer
                              </span>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                ) : (
                  /* Stage B: Write Answer for Selected Question */
                  <div className="space-y-4 animate-in fade-in duration-200">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground gap-1.5 rounded-lg -ml-1"
                      onClick={() => setSelectedQuestion(null)}
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      Back to questions
                    </Button>

                    {/* Pinned Question Context Card (Quora Style) */}
                    <div className="p-3.5 rounded-2xl border-l-4 border-l-sky-500 border border-border/50 bg-sky-500/5 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] font-bold text-sky-600 dark:text-sky-400 uppercase tracking-wider">
                          Answering Question
                        </span>
                        {selectedQuestion.communityName && (
                          <Badge
                            variant="outline"
                            className="text-[10px] h-4.5 px-2 rounded-full border-sky-500/30 text-sky-600 dark:text-sky-300"
                          >
                            c/{selectedQuestion.communityName}
                          </Badge>
                        )}
                        <span className="text-[11px] text-muted-foreground">
                          by {selectedQuestion.authorName || "Community Member"}
                        </span>
                      </div>
                      <h4 className="font-bold text-sm sm:text-base text-foreground leading-snug">
                        {selectedQuestion.title}
                      </h4>
                      {selectedQuestion.details && (
                        <p className="text-xs text-muted-foreground border-t border-border/30 pt-1.5 mt-1">
                          {selectedQuestion.details}
                        </p>
                      )}
                    </div>

                    {/* Answer Composer */}
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <Avatar className="w-6 h-6 ring-1 ring-border/50">
                          <AvatarFallback className="bg-sky-500/20 text-sky-600 font-bold text-[10px]">
                            ME
                          </AvatarFallback>
                        </Avatar>
                        <span className="text-xs font-semibold text-foreground">Your Answer</span>
                      </div>

                      <MentionTagTextarea
                        id="answer-content-input"
                        value={content}
                        onChangeValue={setContent}
                        onMentionSelected={addTaggedPerson}
                        onHashtagSelected={(tag) => setPostTags((prev) => mergeTags(prev, [tag]))}
                        placeholder="Write a helpful, detailed answer... Share step-by-step reasoning, insights, @mentions, or #tags."
                        className="min-h-[160px] text-sm sm:text-base resize-none rounded-xl border-border/60 bg-background focus-visible:ring-1 focus-visible:ring-sky-500/50 p-3.5 leading-relaxed"
                        autoFocus
                      />
                    </div>

                    {/* Answer Attachments */}
                    <div className="pt-2 border-t border-border/40 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-full text-xs h-8 border-border/60 hover:bg-sky-500/10 hover:text-sky-600 gap-1.5"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                          Add Diagram/Image
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className={`rounded-full text-xs h-8 border-border/60 gap-1.5 ${
                            attachedBrainId
                              ? "bg-primary/15 text-primary border-primary/30"
                              : "hover:bg-primary/10 hover:text-primary"
                          }`}
                          onClick={() => setIsWizardOpen(true)}
                        >
                          <BrainCircuit className="w-3.5 h-3.5" />
                          {attachedBrainId ? "Brain Attached" : "Create Brain from Answer"}
                        </Button>
                      </div>
                    </div>

                    {attachedBrainId && (
                      <div className="p-3 rounded-xl border border-primary/30 bg-primary/5 flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-primary/15 flex items-center justify-center text-primary">
                            <BrainCircuit className="w-4 h-4" />
                          </div>
                          <div>
                            <p className="text-xs font-semibold text-foreground">
                              Interactive Decision Brain Attached
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              Supports your answer with interactive decision pathways.
                            </p>
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Remove attached brain"
                          className="h-6 w-6 text-muted-foreground hover:text-destructive"
                          onClick={() => setAttachedBrainId(null)}
                        >
                          <X className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    )}

                    {mediaUrls.length > 0 && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {mediaUrls.map((url, index) => (
                          <div
                            key={index}
                            className="relative group rounded-xl overflow-hidden aspect-video border border-border/50"
                          >
                            <img
                              src={url}
                              alt="Attached"
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                            <Button
                              variant="destructive"
                              size="icon"
                              aria-label="Remove image"
                              className="absolute top-1 right-1 h-5 w-5 opacity-80 group-hover:opacity-100 transition-opacity rounded-full"
                              onClick={() =>
                                setMediaUrls((urls) => urls.filter((_, i) => i !== index))
                              }
                            >
                              <X className="w-3 h-3" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ======================================================== */}
            {/* Part 2 Task 1: NOTE FORMAT — inline photo/text/html      */}
            {/* ======================================================== */}
            {postType === "note" && (
              <div id="note-format-section" className="space-y-4 animate-in fade-in duration-200">
                <div className="flex items-start gap-3 p-3.5 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-xs text-emerald-900 dark:text-emerald-200">
                  <StickyNote className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Note — inline content card</p>
                    <p className="text-emerald-800/90 dark:text-emerald-300/90">
                      Attach a photo, text snippet, or HTML. The content shows inline in the feed —
                      no tap needed.
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <span
                    className="text-xs font-semibold text-muted-foreground"
                    id="note-background-label"
                  >
                    Reading background
                  </span>
                  <div
                    role="group"
                    aria-labelledby="note-background-label"
                    className="flex flex-wrap gap-2"
                  >
                    {NOTE_BACKGROUNDS.map((option) => {
                      const active = noteBackground === option.key;
                      return (
                        <button
                          key={option.key}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setNoteBackground(option.key)}
                          className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition-colors ${
                            active
                              ? "border-primary bg-primary/5 font-semibold"
                              : "border-border/60 hover:bg-muted/40"
                          }`}
                        >
                          <span
                            className={`h-4 w-4 rounded-full ${option.swatchClass}`}
                            aria-hidden="true"
                          />
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Only changes how this note reads in the feed. It is stored with the note on this
                    device.
                  </p>
                </div>

                <div className="max-w-md">
                  <Label
                    htmlFor="note-community"
                    className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"
                  >
                    <Users className="h-3.5 w-3.5" /> Target Circle
                  </Label>
                  <Select
                    value={selectedCommunityId || "general"}
                    onValueChange={(val) => setSelectedCommunityId(val === "general" ? "" : val)}
                  >
                    <SelectTrigger
                      id="note-community"
                      className="h-9 rounded-xl border-border/60 bg-muted/20 text-xs"
                    >
                      <SelectValue placeholder="Choose a Circle" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general">🌍 General Feed</SelectItem>
                      {communities.map((circle) => (
                        <SelectItem key={circle.id} value={circle.id}>
                          c/{circle.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p role="status" className="mt-1.5 text-[11px] text-muted-foreground">
                    Shared Circle delivery is paused while cross-account membership and post access
                    are verified. This selection is currently a local label.
                  </p>
                </div>

                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => notePhotoInputRef.current?.click()}
                  >
                    <ImageIcon className="w-4 h-4" /> Add Photo
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => addNoteAttachment("text")}
                  >
                    <FileText className="w-4 h-4" /> Add Text
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => addNoteAttachment("html")}
                  >
                    <Code className="w-4 h-4" /> Add HTML
                  </Button>
                </div>

                <input
                  ref={notePhotoInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = (e.target as HTMLInputElement).files?.[0];
                    if (!f) return;
                    if (f.size > 1024 * 1024) {
                      toast({
                        title: "Image too large",
                        description: "Please choose an image under 1MB.",
                        variant: "destructive",
                      });
                      e.target.value = "";
                      return;
                    }
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result !== "string") return;
                      const photoData = reader.result;
                      setNoteAttachments((prev) => [
                        ...prev,
                        { type: "photo", data: photoData, caption: "" },
                      ]);
                    };
                    reader.onerror = () => {
                      toast({
                        title: "Couldn't read image",
                        description: "Could not load that image. Please choose another file.",
                        variant: "destructive",
                      });
                    };
                    reader.readAsDataURL(f);
                    e.target.value = "";
                  }}
                />

                {/* Render existing attachments — preview exactly how they'll appear in the feed */}
                {noteAttachments.length === 0 ? (
                  <p className="text-sm text-muted-foreground italic">
                    No attachments yet. Add a photo, text snippet, or HTML above.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {noteAttachments.map((att, i) => (
                      <div
                        key={i}
                        className="relative border border-border/50 rounded-[16px] overflow-hidden bg-card"
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Remove attachment"
                          className="absolute top-2 right-2 z-10 h-7 w-7 rounded-full bg-background/80 hover:bg-background"
                          onClick={() =>
                            setNoteAttachments((prev) => prev.filter((_, idx) => idx !== i))
                          }
                        >
                          <X className="w-3.5 h-3.5" />
                        </Button>
                        {att.type === "photo" && (
                          <img
                            src={att.data}
                            alt="Note attachment"
                            className="w-full max-h-80 object-cover"
                          />
                        )}
                        {att.type === "text" && (
                          <MentionTagTextarea
                            value={att.data}
                            onChangeValue={(next) =>
                              setNoteAttachments((prev) =>
                                prev.map((a, idx) =>
                                  idx === i ? { ...a, data: next } : a,
                                ),
                              )
                            }
                            onMentionSelected={addTaggedPerson}
                            onHashtagSelected={(tag) => setPostTags((prev) => mergeTags(prev, [tag]))}
                            placeholder="Type your text note…"
                            className="border-0 rounded-none min-h-[120px] resize-none focus-visible:ring-0"
                          />
                        )}
                        {att.type === "html" && (
                          <Textarea
                            value={att.data}
                            onChange={(e) =>
                              setNoteAttachments((prev) =>
                                prev.map((a, idx) =>
                                  idx === i ? { ...a, data: e.target.value } : a,
                                ),
                              )
                            }
                            placeholder="<div>Your HTML here</div>"
                            className="border-0 rounded-none min-h-[120px] resize-none font-mono text-xs focus-visible:ring-0"
                          />
                        )}
                        <Input
                          value={att.caption ?? ""}
                          onChange={(e) =>
                            setNoteAttachments((prev) =>
                              prev.map((a, idx) =>
                                idx === i ? { ...a, caption: e.target.value } : a,
                              ),
                            )
                          }
                          placeholder="Caption (optional)"
                          className="border-0 border-t border-border/50 rounded-none text-xs"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ======================================================== */}
            {/* 3. STANDARD POST FORMAT                                  */}
            {/* ======================================================== */}
            {postType === "post" && (
              <div id="standard-post-section" className="space-y-4 animate-in fade-in duration-200">
                {/* Reddit Style Post Format */}

                {/* 1. Circle selection — topic IDs stay hidden legacy metadata for older records. */}
                <div className="mb-2 max-w-md">
                  <Select
                    value={selectedCommunityId || "general"}
                    onValueChange={(val) => setSelectedCommunityId(val === "general" ? "" : val)}
                  >
                    <SelectTrigger
                      id="post-community"
                      className="h-10 text-sm font-semibold rounded-full border-border/60 bg-muted/20 hover:bg-muted/40 transition-colors w-full focus:ring-0"
                    >
                      <SelectValue placeholder="Choose a Circle" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general" className="font-semibold">
                        <span className="flex items-center gap-2">
                          <Users className="w-4 h-4 text-muted-foreground" /> 🌍 General Feed
                        </span>
                      </SelectItem>
                      {communities.map((c) => (
                        <SelectItem key={c.id} value={c.id} className="font-semibold">
                          c/{c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p role="status" className="mt-1.5 text-[11px] text-muted-foreground">
                    Shared Circle delivery is paused while cross-account membership and post access
                    are verified. This selection is currently a local label.
                  </p>
                </div>

                {/* 2. Title Input */}
                <div className="space-y-1">
                  <Input
                    value={postTitle}
                    onChange={(e) => setPostTitle(e.target.value)}
                    placeholder="Title"
                    className="text-lg font-bold border-none focus-visible:ring-0 px-1 placeholder:text-muted-foreground/60 shadow-none bg-transparent"
                  />
                  <div className="h-px bg-border/40 w-full" />
                </div>

                {/* 3. Content Textarea & Autocomplete Hint */}
                <div className="rounded-xl border border-border/60 bg-card focus-within:ring-1 focus-within:ring-primary/50 transition-all">
                  <MentionTagTextarea
                    id="post-content-input"
                    value={content}
                    onChangeValue={setContent}
                    onMentionSelected={addTaggedPerson}
                    onHashtagSelected={(tag) => setPostTags((prev) => mergeTags(prev, [tag]))}
                    placeholder="What are you thinking about, learning, working on, or trying to solve? Type @ to tag someone or # for topics."
                    className="min-h-[140px] text-sm resize-none border-none focus-visible:ring-0 px-4 py-3 leading-relaxed shadow-none bg-transparent"
                    autoFocus
                  />

                  <div className="flex items-center gap-1 p-2 bg-muted/30 border-t border-border/40 overflow-x-auto scrollbar-none rounded-b-xl">
                    <span className="text-[10px] text-muted-foreground/80 font-medium px-1">
                      Supports line breaks, URLs, @person mentions, and #hashtags
                    </span>
                  </div>
                </div>

                {/* Optional Event Creation Box */}
                {isEventMode && (
                  <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 space-y-3 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-primary font-semibold text-xs">
                        <CalendarPlus className="w-4 h-4" />
                        <span>Event Details</span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => setIsEventMode(false)}
                      >
                        Remove Event
                      </Button>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1 sm:col-span-2">
                        <Label htmlFor="event-title-input" className="text-xs">
                          Event Title *
                        </Label>
                        <Input
                          id="event-title-input"
                          value={eventTitle}
                          onChange={(e) => setEventTitle(e.target.value)}
                          placeholder="e.g. Brainstorming Workshop"
                          className="h-8 text-xs bg-background"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="event-date-input" className="text-xs">
                          Date *
                        </Label>
                        <Input
                          id="event-date-input"
                          type="date"
                          value={eventDate}
                          onChange={(e) => setEventDate(e.target.value)}
                          className="h-8 text-xs bg-background"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="event-time-input" className="text-xs">
                          Start Time *
                        </Label>
                        <Input
                          id="event-time-input"
                          type="time"
                          value={eventTime}
                          onChange={(e) => setEventTime(e.target.value)}
                          className="h-8 text-xs bg-background"
                        />
                      </div>
                      <div className="space-y-1 sm:col-span-2">
                        <Label htmlFor="event-location-input" className="text-xs">
                          Location / Link
                        </Label>
                        <Input
                          id="event-location-input"
                          value={eventLocation}
                          onChange={(e) => setEventLocation(e.target.value)}
                          placeholder="Virtual or physical location"
                          className="h-8 text-xs bg-background"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Attachments Section */}
                <div className="pt-2 border-t border-border/40 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full text-xs h-8 border-border/60 gap-1.5 hover:bg-muted/40"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-primary" />
                      Add Photo
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={`rounded-full text-xs h-8 border-border/60 gap-1.5 ${
                        attachedBrainId
                          ? "bg-primary/15 text-primary border-primary/30"
                          : "hover:bg-muted/40"
                      }`}
                      onClick={() => setIsWizardOpen(true)}
                    >
                      <BrainCircuit className="w-3.5 h-3.5 text-primary" />
                      {attachedBrainId ? "Brain Attached" : "Attach Brain"}
                    </Button>
                    <Button
                      type="button"
                      variant={isEventMode ? "secondary" : "outline"}
                      size="sm"
                      className="rounded-full text-xs h-8 border-border/60 gap-1.5"
                      onClick={() => setIsEventMode(!isEventMode)}
                    >
                      <CalendarPlus className="w-3.5 h-3.5 text-primary" />
                      {isEventMode ? "Event Added" : "Add Event"}
                    </Button>
                  </div>
                </div>

                {attachedBrainId && (
                  <div className="p-3 rounded-xl border border-primary/30 bg-primary/5 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-7 h-7 rounded-lg bg-primary/15 flex items-center justify-center text-primary">
                        <BrainCircuit className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-foreground">
                          Interactive Decision Brain Attached
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Connected decision engine module.
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Close"
                      className="h-6 w-6 text-muted-foreground hover:text-destructive"
                      onClick={() => setAttachedBrainId(null)}
                    >
                      <X className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                )}

                {mediaUrls.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {mediaUrls.map((url, index) => (
                      <div
                        key={index}
                        className="relative group rounded-xl overflow-hidden aspect-video border border-border/50"
                      >
                        <img
                          src={url}
                          alt="Attached"
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                        <Button
                          variant="destructive"
                          size="icon"
                          aria-label="Close"
                          className="absolute top-1 right-1 h-5 w-5 opacity-80 group-hover:opacity-100 transition-opacity rounded-full"
                          onClick={() => setMediaUrls((urls) => urls.filter((_, i) => i !== index))}
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Shared Facebook-style Tag People & Hashtags bar across all formats */}
            <div className="rounded-xl border border-border/50 bg-muted/15 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant={isTagPeopleOpen ? "secondary" : "outline"}
                  size="sm"
                  className="h-7 rounded-full text-xs gap-1.5"
                  onClick={() => setIsTagPeopleOpen((open) => !open)}
                >
                  <UserPlus className="h-3.5 w-3.5 text-primary" />
                  Tag people
                </Button>

                {taggedPeople.map((person) => (
                  <Badge
                    key={person.username}
                    variant="secondary"
                    className="bg-primary/10 text-primary text-xs rounded-full px-2.5 py-0.5 flex items-center gap-1"
                  >
                    <span>{person.displayName !== person.username ? `${person.displayName} (@${person.username})` : `@${person.username}`}</span>
                    <button
                      type="button"
                      aria-label={`Remove @${person.username}`}
                      onClick={() => removeTaggedPerson(person.username)}
                      className="rounded-full hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>

              {isTagPeopleOpen && (
                <div className="rounded-lg border border-border/60 bg-background p-2.5 space-y-2">
                  <div className="flex gap-2">
                    <Input
                      aria-label="Search people to tag"
                      placeholder="Search by name or @username (3+ chars for directory)..."
                      value={tagPeopleQuery}
                      onChange={(e) => setTagPeopleQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const first = mentionPeopleCandidates[0];
                          if (first) {
                            addTaggedPerson(first);
                            setTagPeopleQuery("");
                          } else {
                            const manual = cleanUsernameHandle(tagPeopleQuery);
                            if (manual.length >= 2) {
                              addTaggedPerson({ username: manual, displayName: manual });
                              setTagPeopleQuery("");
                            }
                          }
                        }
                      }}
                      className="h-8 text-xs"
                    />
                    {cleanUsernameHandle(tagPeopleQuery).length >= 2 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs shrink-0"
                        onClick={() => {
                          const manual = cleanUsernameHandle(tagPeopleQuery);
                          addTaggedPerson({ username: manual, displayName: manual });
                          setTagPeopleQuery("");
                        }}
                      >
                        Add @{cleanUsernameHandle(tagPeopleQuery)}
                      </Button>
                    )}
                  </div>

                  {isSearchingTagPeople && (
                    <p className="text-[11px] text-muted-foreground">Searching discoverable people…</p>
                  )}

                  {mentionPeopleCandidates.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {mentionPeopleCandidates.map((person) => (
                        <Button
                          key={person.username}
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            addTaggedPerson(person);
                            setTagPeopleQuery("");
                          }}
                          className="h-7 rounded-full border border-border/60 px-2.5 text-xs"
                        >
                          {person.displayName} <span className="ml-1 text-muted-foreground">@{person.username}</span>
                        </Button>
                      ))}
                    </div>
                  ) : (
                    !isSearchingTagPeople && (
                      <p className="text-[11px] text-muted-foreground">
                        {tagPeopleQuery.trim().length < 3
                          ? "Type at least 3 characters to search discoverable users, or enter a @handle to add manually."
                          : "No matching discoverable users found. You can still tag @handle manually."}
                      </p>
                    )
                  )}
                </div>
              )}

              {/* Tags / Hashtags across all 4 formats */}
              <div className="flex flex-wrap gap-1.5 items-center">
                {postTags.map((tag) => (
                  <Badge
                    key={tag}
                    variant="secondary"
                    className="bg-muted text-foreground text-xs rounded-full px-2.5 py-0.5 flex items-center gap-1"
                  >
                    #{tag}
                    <button
                      type="button"
                      aria-label={`Remove tag ${tag}`}
                      onClick={() => setPostTags(postTags.filter((t) => t !== tag))}
                      className="rounded-full hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </Badge>
                ))}
                <div className="flex items-center gap-1.5 bg-background rounded-full px-2.5 py-0.5 border border-border/50 focus-within:border-primary/50">
                  <Hash className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                  <input
                    type="text"
                    aria-label="Add tag"
                    maxLength={40}
                    placeholder="Add tag (Enter or comma)..."
                    className="bg-transparent text-xs outline-none w-44 text-foreground py-1"
                    value={tagInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val.includes(",")) {
                        addTagsFromInput(val);
                      } else {
                        setTagInput(val);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && tagInput.trim()) {
                        e.preventDefault();
                        addTagsFromInput(tagInput);
                      }
                    }}
                  />
                  {tagInput.trim() && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => addTagsFromInput(tagInput)}
                      className="h-6 rounded-full px-2 text-[11px] font-semibold text-primary"
                    >
                      Add
                    </Button>
                  )}
                </div>
                {suggestedHashtags.slice(0, 4).filter((t) => !postTags.some((e) => e.toLowerCase() === t.toLowerCase())).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setPostTags((prev) => mergeTags(prev, [tag]))}
                    className="rounded-full border border-dashed border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:border-primary/50 transition-colors"
                  >
                    +#{tag}
                  </button>
                ))}
              </div>

              {taggedPeople.length > 0 && (
                <p className="text-[11px] text-muted-foreground" role="status">
                  Tagged people link to their profiles; cross-account mention alerts are paused until notifications are verified.
                </p>
              )}
            </div>
          </div>

          <p className="px-4 pb-2 text-xs text-muted-foreground" role="status">
            Text drafts save automatically on this device. New posts start private. Public and Circle posts wait for moderation. New posts remain pending moderation until approved.
          </p>

          {/* Hidden File Input — single shared picker for all post types.
              The previous second <input> with capture="environment" was dead
              code (no caller ever invoked its ref) and just added a second
              invisible file input to the DOM. */}
          <input
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            ref={fileInputRef}
            onChange={handleFileChange}
          />

          {/* Dialog Footer Actions */}
          <DialogFooter className="p-4 sm:px-6 border-t border-border/50 bg-muted/15 flex flex-row items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="rounded-full text-xs text-muted-foreground hover:text-foreground"
              onClick={handleClose}
              disabled={isPublishing}
            >
              Cancel
            </Button>

            <div className="flex items-center gap-2">
              {postType === "question" && (
                <Button
                  type="button"
                  id="btn-submit-question"
                  onClick={handlePublish}
                  disabled={isPublishing || !content.trim()}
                  className="bg-amber-600 hover:bg-amber-500 text-white rounded-full px-5 text-xs font-semibold h-8 shadow-sm"
                >
                  <CircleHelp className="w-3.5 h-3.5 mr-1.5" />
                  Ask Question
                </Button>
              )}

              {postType === "answer" &&
                (selectedQuestion ? (
                  <Button
                    type="button"
                    id="btn-submit-answer"
                    onClick={handlePublish}
                    disabled={isPublishing || !content.trim()}
                    className="bg-sky-600 hover:bg-sky-500 text-white rounded-full px-5 text-xs font-semibold h-8 shadow-sm"
                  >
                    <MessageSquare className="w-3.5 h-3.5 mr-1.5" />
                    Submit Answer
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground italic">
                    Select a question to answer
                  </p>
                ))}

              {postType === "post" && (
                <Button
                  type="button"
                  id="btn-submit-post"
                  onClick={handlePublish}
                  disabled={isPublishing || (!content.trim() && !isEventMode)}
                  className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-full px-5 text-xs font-semibold h-8 shadow-sm"
                >
                  <PenSquare className="w-3.5 h-3.5 mr-1.5" />
                  Post
                </Button>
              )}

              {postType === "note" && (
                <Button
                  type="button"
                  id="btn-submit-note"
                  onClick={handlePublish}
                  disabled={isPublishing || noteAttachments.every((a) => !a.data.trim())}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-full px-5 text-xs font-semibold h-8 shadow-sm"
                >
                  <StickyNote className="w-3.5 h-3.5 mr-1.5" />
                  Post Note
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {isWizardOpen && (
        <Suspense fallback={null}>
          <WizardModal
            isOpen={isWizardOpen}
            onClose={() => setIsWizardOpen(false)}
            onSave={handleBrainSave}
            initialTitle={
              postType === "answer" && selectedQuestion
                ? selectedQuestion.title.slice(0, 80)
                : undefined
            }
            initialDescription={
              postType === "answer" && content.trim()
                ? content.trim()
                : undefined
            }
            initialBrainType={postType === "answer" ? "decision" : undefined}
          />
        </Suspense>
      )}
    </>
  );
}
