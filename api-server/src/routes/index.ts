import { Router, type IRouter } from "express";
import healthRouter from "./health";
import eventsRouter from "./events";
import recommendationsRouter from "./recommendations";
import clientErrorsRouter from "./client-errors";
import cspReportRouter from "./csp-report";
import metricsRouter from "./metrics";
import feedRouter from "./feed";
import feedPrivacyRouter from "./feed-privacy";
import postsRouter from "./posts";
import moderationRouter from "./moderation";
import postRemovalRouter from "./post-removal";
import savedPostsRouter from "./saved-posts";
import postFieldAudienceRouter from "./post-field-audience";
import xpRouter from "./xp";
import phoneVerificationRouter from "./phone-verification";
import profileFieldsRouter from "./profile-fields";
import feedSnapshotsRouter from "./feed-snapshots";
import commentsRouter from "./comments";
import storiesRouter from "./stories";
import messagesRouter from "./messages";
import communitiesRouter from "./communities";
import circleModerationRouter from "./circle-moderation";
import circleContentRouter from "./circle-content";
import circlePollsRouter from "./circle-polls";
import subCirclesRouter from "./sub-circles";
import circlePlatformRouter from "./circle-platform";
import circleNotificationsRouter from "./circle-notifications";
import liveRoomsRouter from "./live-rooms";
import voteStateV2Router from "./vote-state-v2";
import topicsRouter from "./topics";
import brainsRouter from "./brains";
import brainCollaborationRouter from "./brain-collaboration";
import dataApiRouter from "./data-api";
import searchRouter from "./search";
import skillsRouter from "./skills";
import habitsRouter from "./habits";
import discoverRouter from "./discover";
import matchesRouter from "./matches";
import onboardingRouter from "./onboarding";
import personalityRouter from "./personality";
import expertsRouter from "./experts";
import mentorsRouter from "./mentors";
import recallRouter from "./recall";
import meRouter from "./me";
import blocksRouter from "./blocks";
import accountLifecycleRouter from "./account-lifecycle";
import profileMediaRouter from "./profile-media";
import tsrgStatusRouter from "./tsrg-status";
import labelsRouter from "./labels";
import coordinationRouter from "./coordination";
import postReportsRouter from "./post-reports";

const router: IRouter = Router();

router.use(healthRouter);
router.use(meRouter);
router.use(blocksRouter);
router.use(accountLifecycleRouter);
router.use(profileMediaRouter);
router.use(tsrgStatusRouter);
router.use(eventsRouter);
// Phase 3: intelligence router removed (uncalled /intelligence/summary endpoint).
// The analytics-store helpers it used are still available for internal callers.
router.use(recommendationsRouter);
router.use(clientErrorsRouter);
router.use(cspReportRouter);
router.use(metricsRouter);
router.use(feedRouter);
router.use(feedPrivacyRouter);
router.use(postsRouter);
router.use(moderationRouter);
router.use(postRemovalRouter);
router.use(savedPostsRouter);
router.use(postFieldAudienceRouter);
router.use(xpRouter);
router.use(phoneVerificationRouter);
router.use(profileFieldsRouter);
router.use(feedSnapshotsRouter);
router.use(commentsRouter);
router.use(storiesRouter);
router.use(messagesRouter);
router.use(communitiesRouter);
router.use(circleModerationRouter);
router.use(circleContentRouter);
router.use(circlePollsRouter);
router.use(subCirclesRouter);
router.use(circlePlatformRouter);
router.use(circleNotificationsRouter);
router.use(liveRoomsRouter);
router.use(voteStateV2Router);
router.use(topicsRouter);
// Reserve /brains/shared before the generic /brains/:id owner/public read route.
router.use(brainCollaborationRouter);
router.use(brainsRouter);
// Phase 3: verify + provenance routers removed (501 stubs that advertised
// non-existent functionality in llms.txt and /data-quality). Restore them
// only when the real SSR implementations land.
router.use(dataApiRouter);
router.use(searchRouter);
router.use(skillsRouter);
router.use(habitsRouter);
router.use(discoverRouter);
// Mutual matching: daily matches + geo/activity/handshake signal endpoints.
router.use(matchesRouter);
// Phase 0004 — community rebuild routes
router.use(onboardingRouter);
router.use(personalityRouter);
router.use(expertsRouter);
router.use(mentorsRouter);
router.use(recallRouter);
router.use(labelsRouter);
router.use(coordinationRouter);
router.use(postReportsRouter);

export default router;
