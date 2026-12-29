// The oRPC router (plan §6.8; milestone M02, In scope 3): every read and every mutation of the
// account data is a procedure here, served at /api/rpc (the web) and /api/v1 (OpenAPI, the future
// native app). Procedures only adapt: the services check the principal and the input themselves.
// Server Actions call the same procedures through serverClient() (./server.ts), and
// api-parity.test.ts checks that every Server Action names its procedure.
//
// Sign-up, sign-in, e-mail confirmation, password reset and two-factor authentication are Better
// Auth's own HTTP API under /api/auth (cookie or bearer, docs/adr/0004-auth.md).

import { ORPCError, os, type RouterClient, ValidationError } from '@orpc/server';

import { requireStaff2FA, requireUser } from '../auth/guards';
import { eventListSchema, eventPageSchema } from '../dto/events';
import { passportSchema } from '../dto/passport';
import type { Principal } from '../auth/principal';
import { accountOverview, landingInput, landingPath, onboard, onboardingOptions, onboardInput } from '../services/account';
import { adminOverview } from '../services/admin';
import { adminDashboard, adminNavCounts } from '../services/admin-dashboard';
import { adminBillingReport, adminBillingReportInput, adminReport, adminReportInput } from '../services/admin-reports';
import { accountMenu } from '../services/account-menu';
import { listAccounts, listAccountsInput } from '../services/account-directory';
import { recordConsents, recordConsentsInput } from '../services/consent';
import type { RequestMeta } from '../services/context';
import { dashboardOverview } from '../services/dashboard';
import { dashboardNav } from '../services/dashboard-nav';
import { discardEvidence, discardInput } from '../services/evidence';
import { isServiceError } from '../services/errors';
import {
  cancelEvent,
  createEvent,
  eventCancelInput,
  eventCreateInput,
  eventEditor,
  eventEditorInput,
  eventGet,
  eventIdInput,
  eventPosterUploadInput,
  eventRemoveInput,
  eventSlugInput,
  eventsList,
  eventsListInput,
  eventUpdateInput,
  myEvents,
  removeEvent,
  removeEventPoster,
  updateEvent,
  uploadEventPoster,
} from '../services/events';
import {
  closePilotRequest,
  closePilotRequestInput,
  createGrant,
  createGrantInput,
  listGrants,
  listGrantsInput,
  revokeGrant,
  revokeGrantInput,
} from '../services/grants';
import { historicalClaimInput, requestHistoricalTeacher } from '../services/historical';
import {
  acceptClaimLink,
  acceptClaimLinkInput,
  claimLinksInput,
  claimLinkTokenInput,
  getClaimLink,
  listClaimLinks,
  makeClaimLinks,
  replaceClaimLink,
  replaceClaimLinkInput,
} from '../services/organization-claim-links';
import {
  addExam,
  addExamInput,
  addRank,
  addRankInput,
  addSkill,
  addSkillInput,
  attendanceClaimable,
  attendanceClaims,
  certificateIdInput,
  certificateUploadInput,
  claimAttendance,
  claimAttendanceInput,
  decideAttendanceClaim,
  decideAttendanceInput,
  markAttendance,
  recordGrading,
  recordGradingInput,
  setLadder,
  setLadderInput,
  markAttendanceInput,
  myPassport,
  passportGet,
  passportRemoveInput,
  passportSlugInput,
  passportStudents,
  passportStudentsInput,
  removeCertificate,
  removePassportEntry,
  setRankPhotos,
  setRankPhotosInput,
  setVisibility,
  setVisibilityInput,
  updateEntry,
  updateEntryInput,
  uploadCertificate,
  withdrawEntry,
  withdrawEntryInput,
} from '../services/passport';
import { arbitrateInput, arbitrateRelationship } from '../services/arbitration';
import { caseIdInput, caseReplyInput, getPartyCase, myCases, replyToCase } from '../services/cases';
import { instructorOverview, instructorRequestInput, requestInstructorVerification } from '../services/instructor';
import {
  acceptInvitation,
  acceptInvitationInput,
  getInvitation,
  invitationTokenInput,
  inviteInput,
  inviteTeacher,
  sendInvitation,
  sendInvitationInput,
} from '../services/invitations';
import { claimGetInput, claimRequestInput, getClaimOption, requestProfileClaim } from '../services/profile-claims';
import { archiveParts, archivePartsInput, endArchivePart, endPartInput, profileParts, profilePartsInput } from '../services/archive-parts';
import {
  addBibliographyEntry,
  addBibliographyInput,
  archiveBibliography,
  archiveBibliographyInput,
  myBibliography,
  profileBibliography,
  profileBibliographyInput,
  removeBibliographyEntry,
  removeBibliographyInput,
  searchBibliography,
  searchBibliographyInput,
  tieBibliographyEntry,
  tieBibliographyInput,
  untieBibliographyEntry,
  untieBibliographyInput,
  updateBibliographyEntry,
  updateBibliographyInput,
  libraryCatalogue,
  libraryInput,
  archiveWork,
  archiveWorkInput,
} from '../services/bibliography';
import { archivePhoto, archivePhotoInput, archivePhotoPersonInput, archiveUpdatePhotoInput, nameArchivePhotoPerson, unnameArchivePhotoPerson, updateArchivePhoto } from '../services/archive-photo-details';
import { removeBibliographyCover, removeCoverInput, setBibliographyCover, setCoverInput } from '../services/bibliography-covers';
import { archiveRanks, archiveRanksInput, archiveSetRanksInput, setArchiveRanks } from '../services/archive-ranks';
import { archiveSetTeacherUnknownInput, archiveTeacherUnknown, archiveTeacherUnknownInput, setArchiveTeacherUnknown } from '../services/archive-teacher-unknown';
import { addArchivePhoto, archiveAddPhotoInput, archiveMedia, archiveMediaInput, archiveSetProfilePhotoInput, archiveSetVideosInput, setArchiveProfilePhoto, setArchiveVideos } from '../services/archive-media';
import { getPhoto, photoGetInput, photoRemoveInput, photoUploadInput, removePhoto, uploadPhoto } from '../services/photos';
import {
  addGalleryPhoto,
  galleryAddInput,
  galleryGetInput,
  galleryRemoveInput,
  galleryReorderInput,
  gallerySetProfileInput,
  galleryUpdateInput,
  getGallery,
  getOwnGallery,
  removeGalleryPhoto,
  reorderGallery,
  setProfilePhoto,
  updateGalleryPhoto,
} from '../services/gallery';
import {
  getOrganizationPhotos,
  organizationPhotoRemoveInput,
  organizationPhotosGetInput,
  organizationPhotoUploadInput,
  removeOrganizationPhoto,
  uploadOrganizationPhoto,
} from '../services/organization-photos';
import {
  getSchoolPhotos,
  removeSchoolPhoto,
  reorderSchoolPhotos,
  schoolPhotoRemoveInput,
  schoolPhotoReorderInput,
  schoolPhotosGetInput,
  schoolPhotoUpdateInput,
  schoolPhotoUploadInput,
  updateSchoolPhoto,
  uploadSchoolPhoto,
} from '../services/school-photos';
import { myReports, reportInput, reportProfile } from '../services/reports';
import {
  listNotifications,
  listNotificationsInput,
  markAllNotificationsRead,
  markAllReadInput,
  markNotificationsRead,
  markReadInput,
  notificationPreferences,
  setNotificationPreference,
  setPreferenceInput,
  unsubscribe,
  unsubscribeInfo,
  unsubscribeInput,
} from '../services/notifications';
import { myPlan, planCatalog, requestPilotAccess, requestPilotAccessInput, setAccountType, setAccountTypeInput } from '../services/plans';
import {
  approveRelationship,
  endInput,
  endRelationship,
  getRelationship,
  myTeachers,
  rejectInput,
  rejectRelationship,
  relationshipActionInput,
  relationshipIdInput,
  requestInput,
  requestOptions,
  requestTeacher,
  resubmitInput,
  resubmitRelationship,
  studentRequests,
  withdrawRelationship,
  remindRelationship,
} from '../services/relationships';
import {
  addArchiveLink,
  addLinkInput,
  archiveLineageInput,
  archiveSearchInput,
  createArchiveLineage,
  createArchiveRecord,
  createLineageInput,
  createRecordInput,
  publishArchiveRecord,
  publishRecordInput,
  editArchiveLink,
  editLinkInput,
  endArchiveLink,
  endLinkInput,
  getArchiveLineage,
  listArchiveLineages,
  searchArchiveRecords,
  updateArchiveLineage,
  updateLineageInput,
} from '../services/archive-editor';
import { archiveLinks, archiveLinksInput, archiveOverview, archiveOverviewInput, archivePeople, archivePeopleInput, archivePerson, archivePersonInput, archiveTree, archiveTreeInput } from '../services/archive-grids';
import { mergeArchiveRecord, mergeRecordInput } from '../services/archive-merge';
import {
  addReviewNote,
  archiveGetInput,
  archiveUpdateInput,
  assignReviewCase,
  decideReviewCase,
  getArchiveRecord,
  getReviewCase,
  listReviewCases,
  reviewAssignInput,
  reviewDecideInput,
  reviewIdInput,
  reviewListInput,
  reviewNoteInput,
  updateArchiveRecord,
} from '../services/review';
import { setRoleInput, setUserRole } from '../services/roles';
import { eraseAccountAsAdmin, eraseInput } from '../services/account-erasure';
import { listSuspended, suspendAccount, suspendInput, unsuspendAccount, unsuspendInput } from '../services/suspension';
import { restoreInput, restoreProfile, takeDownInput, takeDownProfile } from '../services/takedown';
import { systemStatus } from '../services/system';
import { twoFactorOverview } from '../services/two-factor';
import { profilePublish, profileGet, profileUpdate, profileUpdateInput } from '../services/profile';
import { consentWithdraw, consentWithdrawInput, privacyOverview, requestAccountDeletion, requestDeletionInput } from '../services/privacy';
import { exportAccountData } from '../services/account-export';
import { searchInput, searchQuery } from '../services/search';
import { searchResultSchema } from '../dto/search';
import { reportMissingPlace, reportMissingPlaceInput } from '../services/places';
import { placeSearchSchema, schoolPageSchema, schoolSearchSchema, schoolSitemapSchema } from '../dto/schools';
import {
  confirmSchool,
  createSchool,
  mySchools,
  placeSearchInput,
  placesSearch,
  schoolCreateInput,
  schoolEditor,
  schoolEditorInput,
  schoolGet,
  schoolSitemap,
  schoolIdInput,
  schoolSearchInput,
  schoolSlugInput,
  schoolsInViewport,
  schoolsSearch,
  schoolUpdateInput,
  schoolViewportInput,
  answerInstructorInput,
  answerInstructorInvitation,
  setCoManagerInput,
  setSchoolCoManager,
  submitSchool,
  updateSchool,
} from '../services/schools';
import { adminSchools, adminSchoolsInput } from '../services/school-activity';
import { scheduleGetInput, scheduleUpdateInput, schoolSchedule, updateSchoolSchedule } from '../services/school-schedule';
import { schoolStats, schoolStatsInput, schoolTrackInput, trackSchoolEvent } from '../services/school-stats';
import {
  answerTrial,
  closeTrial,
  declineTrial,
  myTrialInquiries,
  requestTrial,
  trialAnswerInput,
  trialCloseInput,
  trialDeclineInput,
  trialInbox,
  trialInboxInput,
  trialOptions,
  trialOptionsInput,
  trialRequestInput,
  trialWithdrawInput,
  withdrawTrial,
} from '../services/trial-lessons';
import {
  addIdentityCode,
  answerIdentityVouch,
  askIdentityVouch,
  checkIdentityPageCode,
  confirmIdentityCode,
  fileIdentityReport,
  getIdentityReportOption,
  getIdentityVouch,
  identityAddCodeInput,
  identityAskVouchInput,
  identityCheckCodeInput,
  identityConfirmCodeInput,
  identityGetInput,
  identityReportInput,
  identityTriageInput,
  identityVouchAnswerInput,
  identityVouchIdInput,
  triageIdentityReport,
} from '../services/identity-reports';
import {
  answerClaimConfirmation,
  askTeacherToConfirm,
  claimConfirmationAnswerInput,
  claimConfirmationAskInput,
  claimConfirmationIdInput,
  getClaimConfirmation,
} from '../services/claim-confirmations';
import {
  adminBillingGet,
  adminBillingList,
  billingAdminListInput,
  billingMineInput,
  cancelPlanChange,
  cancelSubscription,
  changePlanInput,
  changeSubscriptionPlan,
  checkoutIdInput,
  checkoutInput,
  invoiceIdInput,
  moveTestClock,
  myBilling,
  organizationBilling,
  organizationBillingInput,
  receiptPage,
  replaceCard,
  resumeSubscription,
  startCheckout,
  subscriptionIdInput,
  testCheckout,
  testClockInput,
  testPay,
  testPayInput,
} from '../services/billing';
import { adminFederationTrial, adminTrialInput, endFederationTrial, endTrialInput, startFederationTrial, startTrialInput } from '../services/federation-trials';
import { lineageCardSchema, lineageGraphSchema, lineagePathsSchema, personProfileSchema, profileLinksSchema, profilePartsSchema, profileBibliographySchema, librarySchema, studentsPageSchema, supporterSchema, profileVideosSchema } from '../dto/public';
import { organizationListSchema, organizationPageSchema } from '../dto/organizations';
import { commitImport, discardImport, getImport, importIdInput, importListInput, importPreviewInput, listImports, previewImport } from '../services/organization-import';
import { insightsInput, organizationAnalytics, organizationHeatmap } from '../services/organization-insights';
import { organizationOverview } from '../services/organization-overview';
import { claimsInput, leaveInput, leaveOrganization, myMemberships, organizationClaims, withdrawClaim, withdrawClaimInput } from '../services/organization-separation';
import {
  addAdminInput,
  addMemberInput,
  addOrganizationAdmin,
  addOrganizationMember,
  answerSchoolLink,
  answerSchoolLinkInput,
  applicationOptions,
  applyOrganization,
  endMemberInput,
  endOrganizationMember,
  endSchoolLink,
  linkIdInput,
  manageOrganization,
  myOrganizations,
  mySchoolLinks,
  organizationApplyInput,
  organizationGet,
  organizationIdInput,
  organizationSlugInput,
  organizationsList,
  organizationUpdateInput,
  removeAdminInput,
  removeOrganizationAdmin,
  requestOrganizationSchool,
  requestSchoolInput,
  updateOrganization,
  withdrawNamingInput,
  withdrawOrganizationRequest,
} from '../services/organizations';
import { answerNaming, answerNamingInput, namingMine, namingQueue, reviewNaming, reviewNamingInput } from '../services/naming';
import {
  adminOrganization,
  adminOrganizationInput,
  adminOrganizations,
  adminOrganizationsInput,
  grantOrganizationPlan,
  organizationGrantInput,
  organizationRevokeInput,
  revokeOrganizationPlan,
} from '../services/organization-grants';
import { exploreStartSchema } from '../dto/explore';
import { exploreStart } from '../services/explore-start';
import { homeLine } from '../services/home-line';
import { reportMissingLineage, reportMissingLineageInput } from '../services/lineage-missing';
import { homeLineSchema, homePicksSchema } from '../dto/home';
import { homePicks, myHomePicks, setHomePicks, setHomePicksInput } from '../services/home-picks';
import {
  ancestorsInput,
  egoInput,
  lineageAncestors,
  lineageEgo,
  lineagePaths,
  lineageSubtree,
  pathsInput,
  personInput,
  personProfile,
  personStudents,
  studentsInput,
  subtreeInput,
} from '../services/lineage';
import { lineageCard, lineageCardInput } from '../services/lineage-card';
import { myProfileLinks, profileLinks, profileLinksInput, removeProfileLink, removeProfileLinkInput, setProfileLinks, setProfileLinksInput } from '../services/featured-profile';
import { myProfileVideos, profileVideos, profileVideosInput, removeProfileVideo, removeProfileVideoInput, setProfileVideos, setProfileVideosInput } from '../services/videos';
import { mySupporter, profileSupporter, setSupporter, setSupporterInput, supporterSlugInput } from '../services/supporter';
import { familyGet, familyGetInput, followAdd, followInput, followRemove, followsList } from '../services/family';

import {
  answerNomination,
  answerNominationInput,
  nominateInput,
  nominateSuccessor,
  nominationIdInput,
  requestSuccession,
  revokeNomination,
  successionMine,
  successionRequestInput,
} from '../services/succession';
import { appealDecision, appealInput, disputeSlugInput, lineageReportInput, reportableRelationships, reportLineage } from '../services/disputes';
import { proposeInput, proposeOptions, proposeRecordChange, recordHistory, recordSlugInput } from '../services/stewardship';

export interface RpcContext {
  principal: Principal | null;
  meta: RequestMeta;
}

const base = os.$context<RpcContext>().use(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    // Input that fails its schema: the same shape as a service's field errors.
    if (error instanceof ORPCError && error.cause instanceof ValidationError) {
      const fields: Record<string, string> = {};
      for (const issue of error.cause.issues) {
        const key = String(issue.path?.[0] && typeof issue.path[0] === 'object' ? issue.path[0].key : (issue.path?.[0] ?? 'form'));
        fields[key] ??= issue.message;
      }
      throw new ORPCError('BAD_REQUEST', { status: 400, message: 'Check the highlighted fields.', data: { fields } });
    }
    if (isServiceError(error)) {
      const data = { ...(Object.keys(error.fields).length > 0 ? { fields: error.fields } : {}), ...error.details };
      throw new ORPCError(error.code, {
        status: error.status,
        message: error.message,
        data: Object.keys(data).length > 0 ? data : undefined,
      });
    }
    throw error;
  }
});

// The session is checked before the input (middlewares before .input() run before validation), so
// a request without the right session gets 401 or 403, never the field errors of its body. The
// services check the principal again themselves (CLAUDE.md §5).
const signedIn = base.use(({ context, next }) => {
  requireUser(context.principal);
  return next();
});
const adminWithSecondFactor = base.use(({ context, next }) => {
  requireStaff2FA(context.principal, ['admin']);
  return next();
});
// M10a: the review queue, for every staff role with a verified second factor; the services narrow
// each action further (review.ts).
const staffWithSecondFactor = base.use(({ context, next }) => {
  requireStaff2FA(context.principal);
  return next();
});
// Review 2026-11: taking a profile down and putting it back (a moderator or an administrator).
const moderatorWithSecondFactor = base.use(({ context, next }) => {
  requireStaff2FA(context.principal, ['moderator', 'admin']);
  return next();
});

export const router = {
  account: {
    // The shell's account menu (docs/adr/0035-control-panel.md): own name, photo, address, role, unread count.
    menu: signedIn
      .route({ method: 'GET', path: '/account/menu', summary: "The signed-in account's menu: its own name, profile photo, address, role and unread notifications" })
      .handler(({ context }) => accountMenu(context.principal)),
    me: base
      .route({ method: 'GET', path: '/account/me', summary: 'The signed-in account, its own person and missing consents' })
      .handler(({ context }) => accountOverview(context.principal)),
    landing: signedIn
      .route({ method: 'GET', path: '/account/landing', summary: 'Where the signed-in account goes next (onboarding or the page it asked for)' })
      .input(landingInput)
      .handler(async ({ context, input }) => ({ path: await landingPath(context.principal, input.next) })),
    twoFactor: base
      .route({ method: 'GET', path: '/account/two-factor', summary: 'Two-factor authentication: off, the pending setup, or on with the backup codes left' })
      .handler(({ context }) => twoFactorOverview(context.principal)),
    onboardingOptions: base
      .route({ method: 'GET', path: '/account/onboarding-options', summary: 'Countries, cities and scripts for onboarding' })
      .handler(({ context }) => onboardingOptions(context.principal)),
    onboard: signedIn
      .route({ method: 'POST', path: '/account/onboard', summary: "Create the account's own person (onboarding)" })
      .input(onboardInput)
      .handler(({ context, input }) => onboard(context.principal, input, context.meta)),
    // M08: Student or Sifu; sets the free plan and verifies nothing (DEFAULT D04).
    setType: signedIn
      .route({ method: 'POST', path: '/account/type', summary: 'Choose Student or Sifu: sets the free plan, audited, verifies nothing' })
      .input(setAccountTypeInput)
      .handler(({ context, input }) => setAccountType(context.principal, input, context.meta)),
    // M07: /account/privacy.
    privacy: base
      .route({ method: 'GET', path: '/account/privacy', summary: "The account's consents, its open deletion request and whether its profile is public" })
      .handler(({ context }) => privacyOverview(context.principal)),
    requestDeletion: signedIn
      .route({ method: 'POST', path: '/account/request-deletion', summary: 'Ask for the account to be deleted: opens a review case and notifies the admins, audited' })
      .input(requestDeletionInput)
      .handler(({ context, input }) => requestAccountDeletion(context.principal, input, context.meta)),
    // Review 2026-11-13 (ADR 0088): "Download my data" on /account/privacy; audited, never cached.
    export: signedIn
      .route({ method: 'GET', path: '/account/export', summary: "The signed-in account's own data as one JSON document (no secrets, no other person's private details); audited" })
      .handler(({ context }) => exportAccountData(context.principal, context.meta)),
  },
  consent: {
    record: signedIn
      .route({ method: 'POST', path: '/consent/record', summary: 'Record consents for the current document versions' })
      .input(recordConsentsInput)
      .handler(({ context, input }) => recordConsents(context.principal, input, context.meta)),
    // M07: an optional consent (publication, privacy notice acknowledged); publication also hides the profile.
    withdraw: signedIn
      .route({ method: 'POST', path: '/consent/withdraw', summary: 'Withdraw optional consents: a new consent record each, audited; publication also hides the own profile' })
      .input(consentWithdrawInput)
      .handler(({ context, input }) => consentWithdraw(context.principal, input, context.meta)),
  },
  // M07: the own profile (names in any script, biography, place, public or not).
  profile: {
    get: base
      .route({ method: 'GET', path: '/profile', summary: "The signed-in account's own profile and the editor's options" })
      .handler(({ context }) => profileGet(context.principal)),
    update: signedIn
      .route({ method: 'POST', path: '/profile/update', summary: "Save the account's own profile: names (a Latin-script display name is required), biography, place, public or not; audited" })
      .input(profileUpdateInput)
      .handler(({ context, input }) => profileUpdate(context.principal, input, context.meta)),
    // ADR 0047: the links of a featured profile (Premium Student, Professional Sifu).
    links: signedIn
      .route({ method: 'GET', path: '/profile/links', summary: "The account's own profile links and whether its plan lets it change them" })
      .handler(({ context }) => myProfileLinks(context.principal)),
    setLinks: signedIn
      .route({ method: 'POST', path: '/profile/links/set', summary: "Replace the account's own profile links: up to 5, each a name and an https address, in order (Premium Student or Professional Sifu); audited" })
      .input(setProfileLinksInput)
      .handler(({ context, input }) => setProfileLinks(context.principal, input, context.meta)),
    removeLink: staffWithSecondFactor
      .route({ method: 'POST', path: '/profile/links/remove', summary: 'Remove one profile link with a reason its owner is sent (staff with a verified second factor); audited' })
      .input(removeProfileLinkInput)
      .handler(({ context, input }) => removeProfileLink(context.principal, input, context.meta)),
    // ADR 0100: the books and articles on the account's own profile (free for every account).
    bibliography: signedIn
      .route({ method: 'GET', path: '/profile/bibliography', summary: "The books and articles on the account's own profile, and which of them it may edit" })
      .handler(({ context }) => myBibliography(context.principal)),
    // ADR 0050: videos of a profile (YouTube or Vimeo links only), as many as the plan includes.
    videos: signedIn
      .route({ method: 'GET', path: '/profile/videos', summary: "The account's own profile videos and how many its plan shows" })
      .handler(({ context }) => myProfileVideos(context.principal)),
    setVideos: signedIn
      .route({ method: 'POST', path: '/profile/videos/set', summary: "Replace the account's own profile videos: each a title and a YouTube or Vimeo address, in order, up to the plan's quota; audited" })
      .input(setProfileVideosInput)
      .handler(({ context, input }) => setProfileVideos(context.principal, input, context.meta)),
    removeVideo: staffWithSecondFactor
      .route({ method: 'POST', path: '/profile/videos/remove', summary: 'Remove one profile video with a reason its owner is sent (staff with a verified second factor); audited' })
      .input(removeProfileVideoInput)
      .handler(({ context, input }) => removeProfileVideo(context.principal, input, context.meta)),
    // ADR 0107: whether the member may be picked as the home page's Sifu or student of the day.
    homePicks: signedIn
      .route({ method: 'GET', path: '/profile/home-picks', summary: "The account's own choice to be in the home page's daily draw, and whether the profile can be drawn now" })
      .handler(({ context }) => myHomePicks(context.principal)),
    setHomePicks: signedIn
      .route({ method: 'POST', path: '/profile/home-picks/set', summary: "Join or leave the home page's daily draw, on any plan; audited" })
      .input(setHomePicksInput)
      .handler(({ context, input }) => setHomePicks(context.principal, input, context.meta)),
    // ADR 0049: the Supporter badge, off until the member switches it on.
    supporter: signedIn
      .route({ method: 'GET', path: '/profile/supporter', summary: "The account's own choice to show the Supporter badge, and whether its plan includes it" })
      .handler(({ context }) => mySupporter(context.principal)),
    setSupporter: signedIn
      .route({ method: 'POST', path: '/profile/supporter/set', summary: 'Show or hide the Supporter badge on the own profile (showing needs Premium Student or Professional Sifu); audited' })
      .input(setSupporterInput)
      .handler(({ context, input }) => setSupporter(context.principal, input, context.meta)),
    // Role replay 2026-11-25 (P2-2, ADR 0060): one tap from a confirmed link that is not public yet.
    publish: signedIn
      .route({ method: 'POST', path: '/profile/publish', summary: '"Show my profile publicly": the publication consent and a public own profile, as in the profile editor; audited' })
      .handler(({ context }) => profilePublish(context.principal, context.meta)),
  },
  // ADR 0048: the kung fu family and its private follows (Premium Student, Professional Sifu).
  family: {
    get: signedIn
      .route({ method: 'GET', path: '/family', summary: "The account's own kung fu family: its teachers, classmates and cousins on the public lineage, optionally in one country" })
      .input(familyGetInput)
      .handler(({ context, input }) => familyGet(context.principal, input)),
  },
  follows: {
    list: signedIn
      .route({ method: 'GET', path: '/follows', summary: 'The public people the account follows, with their current rank; follows are private' })
      .handler(({ context }) => followsList(context.principal)),
    add: signedIn
      .route({ method: 'POST', path: '/follows/add', summary: 'Follow a public person, privately (Premium Student or Professional Sifu; at most 500)' })
      .input(followInput)
      .handler(({ context, input }) => followAdd(context.principal, input)),
    remove: signedIn
      .route({ method: 'POST', path: '/follows/remove', summary: 'Stop following a person, on any plan' })
      .input(followInput)
      .handler(({ context, input }) => followRemove(context.principal, input)),
  },
  // M07: people, schools and lineages by any spelling; public records only, the same for everyone.
  search: {
    query: base
      // POST, so the names people type stay out of URLs and the access logs of any proxy (plan §6.4).
      .route({ method: 'POST', path: '/search', summary: 'Search people, schools, organizations and lineages by any spelling of a name (public records only)' })
      .input(searchInput)
      .output(searchResultSchema)
      .handler(({ context, input }) => searchQuery(context.principal, input, context.meta)),
  },
  admin: {
    // The control panel (docs/adr/0035-control-panel.md): counts only, billing for admins only.
    navCounts: staffWithSecondFactor
      .route({ method: 'GET', path: '/admin/nav-counts', summary: 'Open review cases and system problems for the control panel sidebar (staff with a verified second factor)' })
      .handler(({ context }) => adminNavCounts(context.principal)),
    dashboard: staffWithSecondFactor
      .route({ method: 'GET', path: '/admin/dashboard', summary: 'Counts and weekly growth for the control panel dashboard; billing figures for admins only (staff with a verified second factor)' })
      .handler(({ context }) => adminDashboard(context.principal)),
    // ADR 0041: the reports of /admin/reports and their CSV downloads; aggregate counts only.
    reports: staffWithSecondFactor
      .route({ method: 'GET', path: '/admin/reports', summary: 'One report of the control panel over a period: growth, review throughput, archive completeness or schools; aggregate counts only (staff with a verified second factor)' })
      .input(adminReportInput)
      .handler(({ context, input }) => adminReport(context.principal, input)),
    billingReport: adminWithSecondFactor
      .route({ method: 'GET', path: '/admin/reports/billing', summary: 'Subscriptions by plan and status over a period and their monthly value, test mode (admin with a verified second factor)' })
      .input(adminBillingReportInput)
      .handler(({ context, input }) => adminBillingReport(context.principal, input)),
    overview: base
      .route({ method: 'GET', path: '/admin/overview', summary: 'Counts for the admin page (staff with a verified second factor)' })
      .handler(({ context }) => adminOverview(context.principal)),
    setRole: adminWithSecondFactor
      .route({ method: 'POST', path: '/admin/set-role', summary: "Change an account's role (admin with a verified second factor)" })
      .input(setRoleInput)
      .handler(({ context, input }) => setUserRole(context.principal, input, context.meta)),
  },
  // M04: the public lineage reads (plan §6.3). Anonymous callers get the public graph; a signed-in
  // participant also gets their own involved_only relationships, marked (DEFAULT D03).
  home: {
    // ADR 0107: the people of the day on the home page; the lineage of the day is lineage.home.
    picks: base
      .route({ method: 'GET', path: '/home/picks', summary: 'The Sifu and the student of the day on the home page, and the picks of the days before' })
      .output(homePicksSchema)
      .handler(() => homePicks()),
  },
  lineage: {
    ego: base
      .route({ method: 'GET', path: '/lineage/ego', summary: 'Ego network of a person: teachers up, students down, capped' })
      .input(egoInput)
      .output(lineageGraphSchema)
      .handler(({ context, input }) => lineageEgo(context.principal, input, context.meta)),
    ancestors: base
      .route({ method: 'GET', path: '/lineage/ancestors', summary: 'Every recorded ancestor of a person' })
      .input(ancestorsInput)
      .output(lineageGraphSchema)
      .handler(({ context, input }) => lineageAncestors(context.principal, input, context.meta)),
    subtree: base
      .route({ method: 'GET', path: '/lineage/subtree', summary: 'Descendants of a person, optionally in one lineage, to a depth' })
      .input(subtreeInput)
      .output(lineageGraphSchema)
      .handler(({ context, input }) => lineageSubtree(context.principal, input, context.meta)),
    paths: base
      .route({ method: 'GET', path: '/lineage/paths', summary: 'Routes of descent from the earliest recorded teachers to a person' })
      .input(pathsInput)
      .output(lineagePathsSchema)
      .handler(({ context, input }) => lineagePaths(context.principal, input, context.meta)),
    // M05: the explorer's starting points (public lineages with a public root).
    start: base
      .route({ method: 'GET', path: '/lineage/start', summary: 'Public lineages with their public root: where the explorer starts' })
      .output(exploreStartSchema)
      .handler(({ context }) => exploreStart(context.meta)),
    // Journey review 2026-11-26 (P1-4, ADR 0078): the home page's line of a real public lineage.
    home: base
      .route({ method: 'GET', path: '/lineage/home', summary: "The lineage of the day on the home page, from its root down, with its public counts" })
      .output(homeLineSchema)
      .handler(() => homeLine()),
    // Journey review 2026-11-26 (P2-2): "My lineage is not listed" tells the archivists.
    reportMissing: signedIn
      .route({ method: 'POST', path: '/lineage/report-missing', summary: 'Tell the archivists a lineage is missing from the list (its name; at most five a day); audited' })
      .input(reportMissingLineageInput)
      .handler(({ context, input }) => reportMissingLineage(context.principal, input, context.meta)),
  },
  people: {
    get: base
      .route({ method: 'GET', path: '/people/{slug}', summary: 'Public profile of a person (404 when missing or not public)' })
      .input(personInput)
      .output(personProfileSchema)
      .handler(({ context, input }) => personProfile(context.principal, input, context.meta)),
    students: base
      .route({ method: 'GET', path: '/people/{slug}/students', summary: "A page of a person's students, active then historical" })
      .input(studentsInput)
      .output(studentsPageSchema)
      .handler(({ context, input }) => personStudents(context.principal, input, context.meta)),
    // ADR 0045: the lineage card, only for a public person whose plan includes it.
    card: base
      .route({ method: 'GET', path: '/people/{slug}/card', summary: "A member's lineage card: their public routes of descent (404 unless public and their plan includes it)" })
      .input(lineageCardInput)
      .output(lineageCardSchema)
      .handler(({ context, input }) => lineageCard(context.principal, input, context.meta)),
    // ADR 0047: the links of a featured profile; none unless the person's plan includes them.
    links: base
      .route({ method: 'GET', path: '/people/{slug}/links', summary: "A member's profile links (none unless their plan includes the featured profile; 404 unless public)" })
      .input(profileLinksInput)
      .output(profileLinksSchema)
      .handler(({ context, input }) => profileLinks(context.principal, input)),
    // ADR 0050: a member's videos (YouTube or Vimeo ids), as many as their plan includes.
    videos: base
      .route({ method: 'GET', path: '/people/{slug}/videos', summary: "A member's profile videos (as many as their plan includes; 404 unless public)" })
      .input(profileVideosInput)
      .output(profileVideosSchema)
      .handler(({ context, input }) => profileVideos(context.principal, input)),
    // ADR 0095: the parts of the system (the long pole) between a public person and other public people.
    parts: base
      .route({ method: 'GET', path: '/people/{slug}/parts', summary: 'The parts of the system (a weapon, a form) a person learned from or taught to other public people, apart from the lineage (404 unless public)' })
      .input(profilePartsInput)
      .output(profilePartsSchema)
      .handler(({ context, input }) => profileParts(context.principal, input)),
    // ADR 0100: the books and articles of a public person, from the shared catalogue.
    bibliography: base
      .route({ method: 'GET', path: '/people/{slug}/bibliography', summary: 'The books and articles a public person wrote, that are about them or that mention them, with the other public people of each work (404 unless public)' })
      .input(profileBibliographyInput)
      .output(profileBibliographySchema)
      .handler(({ context, input }) => profileBibliography(context.principal, input)),
    // ADR 0049: whether a member shows the Supporter badge (their choice, on a plan that includes it).
    supporter: base
      .route({ method: 'GET', path: '/people/{slug}/supporter', summary: "Whether a member shows the Supporter badge (their own choice, on a plan that includes it; 404 unless public)" })
      .input(supporterSlugInput)
      .output(supporterSchema)
      .handler(({ context, input }) => profileSupporter(context.principal, input)),
  },
  // M08: plans, test plans, notifications and the dashboard (plan §5.6, §6.5).
  plans: {
    catalog: base
      .route({ method: 'GET', path: '/plans', summary: 'The plan matrix: plans, proposed prices (not final) and features with their availability' })
      .handler(() => planCatalog()),
    mine: base
      .route({ method: 'GET', path: '/plans/mine', summary: "The signed-in account's type, plan in effect, grants and open pilot request" })
      .handler(({ context }) => myPlan(context.principal)),
    requestPilotAccess: signedIn
      .route({ method: 'POST', path: '/plans/request-pilot-access', summary: 'Ask the admins for pilot access to a plan; notifies them and never charges' })
      .input(requestPilotAccessInput)
      .handler(({ context, input }) => requestPilotAccess(context.principal, input, context.meta)),
  },
  grants: {
    list: adminWithSecondFactor
      .route({ method: 'GET', path: '/admin/grants', summary: 'Plan grants and open pilot requests (admin with a verified second factor)' })
      .input(listGrantsInput)
      .handler(({ context, input }) => listGrants(context.principal, input)),
    create: adminWithSecondFactor
      .route({ method: 'POST', path: '/admin/grants/create', summary: 'Give a test or complimentary plan with a reason, start and end (admin, audited)' })
      .input(createGrantInput)
      .handler(({ context, input }) => createGrant(context.principal, input, context.meta)),
    revoke: adminWithSecondFactor
      .route({ method: 'POST', path: '/admin/grants/revoke', summary: 'Revoke a plan grant with a reason (admin, audited); confirmed links stay confirmed' })
      .input(revokeGrantInput)
      .handler(({ context, input }) => revokeGrant(context.principal, input, context.meta)),
    // M08 review round 2: the other answer to a pilot access request.
    closeRequest: adminWithSecondFactor
      .route({ method: 'POST', path: '/admin/grants/close-request', summary: 'Close a pilot access request without giving the plan, with a reason (admin, audited)' })
      .input(closePilotRequestInput)
      .handler(({ context, input }) => closePilotRequest(context.principal, input, context.meta)),
  },
  notifications: {
    list: base
      .route({
        method: 'GET',
        path: '/notifications',
        summary: "The signed-in account's notifications, newest first, 20 a page, optionally of one category (M18), and its unread count",
      })
      .input(listNotificationsInput)
      .handler(({ context, input }) => listNotifications(context.principal, input)),
    markRead: signedIn
      .route({ method: 'POST', path: '/notifications/mark-read', summary: 'Mark own notifications read: some by id, or all' })
      .input(markReadInput)
      .handler(({ context, input }) => markNotificationsRead(context.principal, input)),
    // M18: lifecycle notices (docs/adr/0021-notices.md).
    markAllRead: signedIn
      .route({ method: 'POST', path: '/notifications/mark-all-read', summary: 'Mark every own notification read, or every one of a category' })
      .input(markAllReadInput)
      .handler(({ context, input }) => markAllNotificationsRead(context.principal, input)),
    preferences: signedIn
      .route({
        method: 'GET',
        path: '/notifications/preferences',
        summary: 'E-mail on or off per category of notices; security and account are always on; dashboard notices always on',
      })
      .handler(({ context }) => notificationPreferences(context.principal)),
    setPreference: signedIn
      .route({ method: 'POST', path: '/notifications/preferences/set', summary: 'Switch the e-mail of one category on or off (never security or account); old unsubscribe links stop working' })
      .input(setPreferenceInput)
      .handler(({ context, input }) => setNotificationPreference(context.principal, input)),
    unsubscribeInfo: base
      .route({ method: 'GET', path: '/notifications/unsubscribe', summary: 'What an unsubscribe link from an e-mail switches off; no sign-in; 404 once the preference changed' })
      .input(unsubscribeInput)
      .handler(({ input }) => unsubscribeInfo(input)),
    unsubscribe: base
      .route({ method: 'POST', path: '/notifications/unsubscribe', summary: "Switch off the e-mails of an unsubscribe link's category, without signing in (idempotent)" })
      .input(unsubscribeInput)
      .handler(({ input }) => unsubscribe(input)),
  },
  // M09: teacher requests and independent approvals (plan §6.3, §6.7). Every mutation takes an
  // idempotency key; the services check who may do what (relationships.ts, the authorization matrix).
  relationships: {
    request: signedIn
      .route({ method: 'POST', path: '/relationships/request', summary: 'Ask a teacher to confirm that they taught you: pending, visible only to the two of you and the reviewers' })
      .input(requestInput)
      .handler(({ context, input }) => requestTeacher(context.principal, input, context.meta)),
    resubmit: signedIn
      .route({ method: 'POST', path: '/relationships/resubmit', summary: 'Correct a declined request and send it again (the student)' })
      .input(resubmitInput)
      .handler(({ context, input }) => resubmitRelationship(context.principal, input, context.meta)),
    approve: signedIn
      .route({ method: 'POST', path: '/relationships/approve', summary: "Approve a student's request (the teacher): verified and public; refused at the plan's limit" })
      .input(relationshipActionInput)
      .handler(({ context, input }) => approveRelationship(context.principal, input, context.meta)),
    reject: signedIn
      .route({ method: 'POST', path: '/relationships/reject', summary: "Decline a student's request with a neutral reason (the teacher); the student can correct it" })
      .input(rejectInput)
      .handler(({ context, input }) => rejectRelationship(context.principal, input, context.meta)),
    withdraw: signedIn
      .route({ method: 'POST', path: '/relationships/withdraw', summary: 'Withdraw a request that waits or was declined (the student)' })
      .input(relationshipActionInput)
      .handler(({ context, input }) => withdrawRelationship(context.principal, input, context.meta)),
    // Role replay 2026-11-25 (P2-1, ADR 0060).
    remind: signedIn
      .route({ method: 'POST', path: '/relationships/remind', summary: 'Send the teacher a reminder of a request that has waited 14 days or more (the student; at most once every 14 days)' })
      .input(relationshipActionInput)
      .handler(({ context, input }) => remindRelationship(context.principal, input, context.meta)),
    end: signedIn
      .route({ method: 'POST', path: '/relationships/end', summary: 'Mark the training as ended (the student or the teacher): the link stays, as historical' })
      .input(endInput)
      .handler(({ context, input }) => endRelationship(context.principal, input, context.meta)),
    mine: base
      .route({ method: 'GET', path: '/relationships/mine', summary: "The signed-in account's teachers and its requests to teachers" })
      .handler(({ context }) => myTeachers(context.principal)),
    incoming: base
      .route({ method: 'GET', path: '/relationships/incoming', summary: 'Requests waiting for the signed-in teacher, their students and the approval allowance' })
      .handler(({ context }) => studentRequests(context.principal)),
    options: base
      .route({ method: 'GET', path: '/relationships/options', summary: 'The lineages and schools the request form offers' })
      .handler(({ context }) => requestOptions(context.principal)),
    get: base
      .route({ method: 'GET', path: '/relationships/{id}', summary: 'One relationship, for its student, its teacher or a reviewer (404 for anyone else)' })
      .input(relationshipIdInput)
      .handler(({ context, input }) => getRelationship(context.principal, input)),
    // M10a: a historical or deceased teacher, confirmed by the review committee from evidence.
    requestHistorical: signedIn
      .route({
        method: 'POST',
        path: '/relationships/request-historical',
        summary: 'Claim training with a historical or deceased teacher, with evidence: under review, visible only to you and the reviewers',
      })
      .input(historicalClaimInput)
      .handler(({ context, input }) => requestHistoricalTeacher(context.principal, input, context.meta)),
    // M10b: a living teacher who is not on WingChunRoots yet (plan §6.7).
    invite: signedIn
      .route({
        method: 'POST',
        path: '/relationships/invite',
        summary:
          'Name a living teacher who is not here yet, with a request awaiting their claim and an optional e-mail invitation: a public unclaimed record found in search (teacherId), or a new unclaimed record from the names; visible only to you, them and the reviewers',
      })
      .input(inviteInput)
      .handler(({ context, input }) => inviteTeacher(context.principal, input, context.meta)),
  },
  // M10b: invitation links (/invite/<token>). The token is the secret: it travels only in request
  // bodies, never in an API address; only its SHA-256 hash is stored.
  invitations: {
    send: signedIn
      .route({ method: 'POST', path: '/invitations/send', summary: 'Send (or send again) the e-mail invitation of a request awaiting the teacher’s claim (the student); an older link stops working' })
      .input(sendInvitationInput)
      .handler(({ context, input }) => sendInvitation(context.principal, input, context.meta)),
    get: base
      .route({ method: 'POST', path: '/invitations/view', summary: 'What an invitation link is about and whether the signed-in account can accept it (404 for an unknown link)' })
      .input(invitationTokenInput)
      .handler(({ context, input }) => getInvitation(context.principal, input)),
    accept: signedIn
      .route({ method: 'POST', path: '/invitations/accept', summary: 'Accept an invitation: claim the unclaimed record, reviewed by an archivist before it becomes yours; single use' })
      .input(acceptInvitationInput)
      .handler(({ context, input }) => acceptInvitation(context.principal, input, context.meta)),
  },
  // ADR 0040: "Is this you? Ask to claim this profile" on a public record, without an invitation.
  claims: {
    get: signedIn
      .route({ method: 'GET', path: '/claims/{slug}', summary: 'Whether the signed-in account can ask to claim this public profile now, and why not (404 for a profile that is not public)' })
      .input(claimGetInput)
      .handler(({ context, input }) => getClaimOption(context.principal, input)),
    request: signedIn
      .route({
        method: 'POST',
        path: '/claims/request',
        summary: 'Ask to claim a public, unclaimed profile of a living person as your own: a review case an archivist decides; one waiting claim at a time',
      })
      .input(claimRequestInput)
      .handler(({ context, input }) => requestProfileClaim(context.principal, input, context.meta)),
  },
  // ADR 0074: the claim link an organization's admin passes on to an imported member.
  claimLinks: {
    get: base
      .route({ method: 'POST', path: '/claim-links/view', summary: 'What an organization’s claim link is about and whether the signed-in account can use it (404 for an unknown, used or revoked link)' })
      .input(claimLinkTokenInput)
      .handler(({ context, input }) => getClaimLink(context.principal, input)),
    accept: signedIn
      .route({
        method: 'POST',
        path: '/claim-links/accept',
        summary: 'Ask to claim the imported record of an organization’s claim link: a review case the reviewers decide (never an automatic sign-in); single use',
      })
      .input(acceptClaimLinkInput)
      .handler(({ context, input }) => acceptClaimLink(context.principal, input, context.meta)),
  },
  // M10b: instructor verification of a Sifu (plan §6.5, DEFAULT D04/D13).
  instructor: {
    mine: base
      .route({ method: 'GET', path: '/instructor', summary: "The signed-in account's instructor status (verified or unverified) and its newest verification case" })
      .handler(({ context }) => instructorOverview(context.principal)),
    request: signedIn
      .route({ method: 'POST', path: '/instructor/request', summary: 'Send evidence that you are an instructor (a Sifu): a review case an archivist decides' })
      .input(instructorRequestInput)
      .handler(({ context, input }) => requestInstructorVerification(context.principal, input, context.meta)),
  },
  // M10b: "Report profile": one report per account and profile; no automatic hiding.
  reports: {
    mine: base
      .route({ method: 'GET', path: '/reports/mine', summary: "The signed-in account's reports of profiles and where each stands" })
      .handler(({ context }) => myReports(context.principal)),
    create: signedIn
      .route({ method: 'POST', path: '/reports/create', summary: 'Report a public profile (copyright, spam, inappropriate, misleading): a review case for the moderators; once per profile' })
      .input(reportInput)
      .handler(({ context, input }) => reportProfile(context.principal, input, context.meta)),
  },
  // M10b: a party's own review cases (profile claims, instructor verifications, disputes).
  cases: {
    mine: base
      .route({ method: 'GET', path: '/cases', summary: "The signed-in account's own review cases: profile claims, instructor verifications and disputes about its relationships" })
      .handler(({ context }) => myCases(context.principal)),
    get: base
      .route({ method: 'GET', path: '/cases/{id}', summary: "One of the account's own cases: status, the reviewers' notes, own replies and files, the decision (404 for anyone else)" })
      .input(caseIdInput)
      .handler(({ context, input }) => getPartyCase(context.principal, input)),
    reply: signedIn
      .route({ method: 'POST', path: '/cases/reply', summary: 'Answer the reviewers of an own open case; a case waiting for information goes back to them' })
      .input(caseReplyInput)
      .handler(({ context, input }) => replyToCase(context.principal, input, context.meta)),
  },
  // M10a: evidence files. The upload and the download are binary route handlers outside the router
  // (POST /api/evidence/upload, GET /api/evidence/{id}; documented in this contract as well).
  evidence: {
    discard: signedIn
      .route({ method: 'POST', path: '/evidence/discard', summary: 'Remove an own evidence file that is in no claim yet (the uploader)' })
      .input(discardInput)
      .handler(({ context, input }) => discardEvidence(context.principal, input, context.meta)),
  },
  // M14: profile photos (docs/adr/0016-profile-photos.md). The upload is multipart/form-data with
  // one `file` (JPEG, PNG or WebP, at most 5 MB, refused by size before the body is buffered:
  // src/server/rpc/handler.ts); the photo itself is served by GET /api/photos/{id}/{hash}/{size}.webp.
  photos: {
    get: base
      .route({ method: 'GET', path: '/photos/{slug}', summary: "A person's current profile photo (the 96 px and 512 px addresses), and whether this viewer may change or remove it; 404 for a person this viewer may not see" })
      .input(photoGetInput)
      .handler(({ context, input }) => getPhoto(context.principal, input)),
    upload: signedIn
      .route({
        method: 'POST',
        path: '/photos/upload',
        summary:
          'Upload or replace the profile photo of your own person (multipart `file`: JPEG, PNG or WebP, at most 5 MB): metadata and location removed, cropped to a square (optional `crop`: the visible part, as shares of the photo; the centre without it), stored as WebP at 96 and 512 px; counts as one photo of your plan (D07); audited',
      })
      .input(photoUploadInput)
      .handler(({ context, input }) => uploadPhoto(context.principal, input, context.meta)),
    remove: signedIn
      .route({
        method: 'POST',
        path: '/photos/remove',
        summary: "Remove a profile photo: your own (no slug), or as staff with a verified second factor anyone's, with a reason kept in the audit log; audited",
      })
      .input(photoRemoveInput)
      .handler(({ context, input }) => removePhoto(context.principal, input, context.meta)),
  },
  // M16: a person's gallery (docs/adr/0019-galleries.md). The profile photo is one of its photos;
  // every photo counts against the plan's `photos` allowance (DEFAULT D07). The upload is
  // multipart/form-data like photos.upload; the images are served by GET /api/photos/{id}/{hash}/{file}.
  gallery: {
    mine: signedIn
      .route({ method: 'GET', path: '/gallery/mine', summary: 'Your own gallery, with your plan\'s photo allowance and, at the limit, the upgrade offer; 404 without a profile yet' })
      .handler(({ context }) => getOwnGallery(context.principal)),
    get: base
      .route({
        method: 'GET',
        path: '/gallery/{slug}',
        summary: "A person's gallery (the photos in their order, their captions, which is the profile photo); for its owner also the allowance and, at the limit, the upgrade offer; 404 for a person this viewer may not see",
      })
      .input(galleryGetInput)
      .handler(({ context, input }) => getGallery(context.principal, input)),
    add: signedIn
      .route({
        method: 'POST',
        path: '/gallery/add',
        summary:
          'Add a photo to your own gallery (multipart `file`: JPEG, PNG or WebP, at most 5 MB; optional `caption`): metadata and location removed, stored as WebP squares and the whole photo; counts against your plan (D07, ENTITLEMENT_REQUIRED at the limit); audited',
      })
      .input(galleryAddInput)
      .handler(({ context, input }) => addGalleryPhoto(context.principal, input, context.meta)),
    remove: signedIn
      .route({ method: 'POST', path: '/gallery/remove', summary: "Remove a photo of your own gallery, or as staff with a verified second factor anyone's, with a reason kept in the audit log; audited" })
      .input(galleryRemoveInput)
      .handler(({ context, input }) => removeGalleryPhoto(context.principal, input, context.meta)),
    update: signedIn
      .route({ method: 'POST', path: '/gallery/update', summary: 'Change the caption of a photo of your own gallery (the alt text in the viewer); audited' })
      .input(galleryUpdateInput)
      .handler(({ context, input }) => updateGalleryPhoto(context.principal, input, context.meta)),
    reorder: signedIn
      .route({ method: 'POST', path: '/gallery/reorder', summary: 'Put the photos of your own gallery in a new order (every photo once; CONFLICT when the gallery changed); audited' })
      .input(galleryReorderInput)
      .handler(({ context, input }) => reorderGallery(context.principal, input, context.meta)),
    setProfile: signedIn
      .route({ method: 'POST', path: '/gallery/profile', summary: 'Make a photo of your own gallery your profile photo; the previous one stays in the gallery; with `crop`, also choose its visible part (for the current profile photo too); audited' })
      .input(gallerySetProfileInput)
      .handler(({ context, input }) => setProfilePhoto(context.principal, input, context.meta)),
  },
  // M16: a school's logo and room photos (a gallery of its own, DEFAULT D07: at most 12 room photos),
  // for the account that listed the school; shown on the public page through schools.get.
  schoolPhotos: {
    get: signedIn
      .route({ method: 'GET', path: '/schools/mine/{schoolId}/photos', summary: "The logo and room photos of one of your schools, for its editor (or staff with a verified second factor); 404 for any other school" })
      .input(schoolPhotosGetInput)
      .handler(({ context, input }) => getSchoolPhotos(context.principal, input)),
    upload: signedIn
      .route({
        method: 'POST',
        path: '/schools/photos/upload',
        summary:
          'Upload the logo or the banner of your school (replacing the old one) or one more room photo (multipart `schoolId`, `kind` logo|banner|room, `file`, optional `caption`): metadata and location removed, stored as WebP; at most 12 room photos (D07, CONFLICT past it); audited',
      })
      .input(schoolPhotoUploadInput)
      .handler(({ context, input }) => uploadSchoolPhoto(context.principal, input, context.meta)),
    remove: signedIn
      .route({ method: 'POST', path: '/schools/photos/remove', summary: "Remove a photo of your school, or as staff with a verified second factor any school's, with a reason kept in the audit log; audited" })
      .input(schoolPhotoRemoveInput)
      .handler(({ context, input }) => removeSchoolPhoto(context.principal, input, context.meta)),
    update: signedIn
      .route({ method: 'POST', path: '/schools/photos/update', summary: 'Change the caption of a room photo of your school; audited' })
      .input(schoolPhotoUpdateInput)
      .handler(({ context, input }) => updateSchoolPhoto(context.principal, input, context.meta)),
    reorder: signedIn
      .route({ method: 'POST', path: '/schools/photos/reorder', summary: "Put your school's room photos in a new order (every photo once; CONFLICT when they changed); audited" })
      .input(schoolPhotoReorderInput)
      .handler(({ context, input }) => reorderSchoolPhotos(context.principal, input, context.meta)),
  },
  // ADR 0052: an organization's logo and banner, for its admins; shown on its public page and card
  // through organizations.get and organizations.list.
  organizationPhotos: {
    get: signedIn
      .route({ method: 'GET', path: '/organizations/mine/{organizationId}/photos', summary: 'The logo and banner of an organization you administer (or staff with a verified second factor); 404 for any other organization' })
      .input(organizationPhotosGetInput)
      .handler(({ context, input }) => getOrganizationPhotos(context.principal, input)),
    upload: signedIn
      .route({
        method: 'POST',
        path: '/organizations/photos/upload',
        summary:
          'Upload the logo or the banner of an organization you administer, replacing the old one (multipart `organizationId`, `kind` logo|banner, `file`): metadata and location removed, stored as WebP; audited',
      })
      .input(organizationPhotoUploadInput)
      .handler(({ context, input }) => uploadOrganizationPhoto(context.principal, input, context.meta)),
    remove: signedIn
      .route({ method: 'POST', path: '/organizations/photos/remove', summary: "Remove the logo or the banner of an organization you administer, or as staff with a verified second factor any organization's, with a reason kept in the audit log (its admins are told); audited" })
      .input(organizationPhotoRemoveInput)
      .handler(({ context, input }) => removeOrganizationPhoto(context.principal, input, context.meta)),
  },
  // M10a: the review queue (staff with a verified second factor; plan §5.6, §6.7).
  review: {
    list: staffWithSecondFactor
      .route({ method: 'GET', path: '/review', summary: 'The review queue: cases by kind, status and assignee, sorted and paged (staff with a verified second factor)' })
      .input(reviewListInput)
      .handler(({ context, input }) => listReviewCases(context.principal, input)),
    get: staffWithSecondFactor
      .route({ method: 'GET', path: '/review/{id}', summary: 'One review case: the relationship, the evidence, the notes and the allowed actions' })
      .input(reviewIdInput)
      .handler(({ context, input }) => getReviewCase(context.principal, input)),
    assign: staffWithSecondFactor
      .route({ method: 'POST', path: '/review/assign', summary: 'Take a case, give it to another reviewer (an administrator) or unassign it; audited' })
      .input(reviewAssignInput)
      .handler(({ context, input }) => assignReviewCase(context.principal, input, context.meta)),
    decide: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/review/decide',
        summary:
          'Decide a case: verify, refuse with a reason, or ask for more information (claims and instructors: an archivist or administrator; reports and disputes: a moderator or administrator); audited',
      })
      .input(reviewDecideInput)
      .handler(({ context, input }) => decideReviewCase(context.principal, input, context.meta)),
    // M10b (DEFAULT D19): a verified relationship in arbitration, with a reason both parties read.
    arbitrate: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/review/arbitrate',
        summary: 'Set a verified relationship in arbitration with a reason (a moderator or administrator): public pages show "Disputed"; both parties are notified and asked for evidence; audited',
      })
      .input(arbitrateInput)
      .handler(({ context, input }) => arbitrateRelationship(context.principal, input, context.meta)),
    note: staffWithSecondFactor
      .route({ method: 'POST', path: '/review/note', summary: 'Add an internal note to a case (reviewers only); audited' })
      .input(reviewNoteInput)
      .handler(({ context, input }) => addReviewNote(context.principal, input, context.meta)),
    // Role replay 2026-11-25 (P3-8, docs/adr/0067-ask-teacher-to-confirm.md).
    askTeacher: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/review/ask-teacher',
        summary: 'Ask a verified teacher (with an account) of the record a profile claim is about whether the claim is their student’s (the reviewer who may ask the claimant); the teacher is notified; once per case and teacher; audited',
      })
      .input(claimConfirmationAskInput)
      .handler(({ context, input }) => askTeacherToConfirm(context.principal, input, context.meta)),
  },
  // ADR 0067: the asked teacher's side.
  claimConfirmations: {
    get: signedIn
      .route({ method: 'GET', path: '/claim-confirmations/{id}', summary: 'A reviewers’ question to you, as a teacher, about a claim of your student’s profile; 404 for anyone else' })
      .input(claimConfirmationIdInput)
      .handler(({ context, input }) => getClaimConfirmation(context.principal, input)),
    answer: signedIn
      .route({ method: 'POST', path: '/claim-confirmations/answer', summary: 'Answer the reviewers’ question once (yes, no or not sure, with an optional note only they read); the assigned reviewer is told; audited' })
      .input(claimConfirmationAnswerInput)
      .handler(({ context, input }) => answerClaimConfirmation(context.principal, input, context.meta)),
  },
  // ADR 0089: "This account is pretending to be me" (impersonation reports).
  identity: {
    get: signedIn
      .route({ method: 'GET', path: '/identity-reports/option/{slug}', summary: 'Whether you may report a public profile as pretending to be you, as an impostor report (you have no profile) or a duplicate (you have one), and the proof routes' })
      .input(identityGetInput)
      .handler(({ context, input }) => getIdentityReportOption(context.principal, input)),
    report: signedIn
      .route({
        method: 'POST',
        path: '/identity-reports',
        summary: 'Report that a public profile run by another account is yours (one open report per account, three in 30 days): a review case; nothing changes for the profile until a moderator checks it; audited',
      })
      .input(identityReportInput)
      .handler(({ context, input }) => fileIdentityReport(context.principal, input, context.meta)),
    triage: moderatorWithSecondFactor
      .route({
        method: 'POST',
        path: '/identity-reports/triage',
        summary: 'The first check of an impersonation report (a moderator or administrator with a verified second factor): hold the profile for 30 days (proof due in 14; its account is told) or close the report with a reason; audited',
      })
      .input(identityTriageInput)
      .handler(({ context, input }) => triageIdentityReport(context.principal, input, context.meta)),
    askVouch: signedIn
      .route({ method: 'POST', path: '/identity-reports/vouches', summary: 'One side of a held impersonation report asks a verified teacher or a verified member (by profile address) to vouch for it; they are notified; audited' })
      .input(identityAskVouchInput)
      .handler(({ context, input }) => askIdentityVouch(context.principal, input, context.meta)),
    addCode: signedIn
      .route({
        method: 'POST',
        path: '/identity-reports/codes',
        summary: 'One side of a held impersonation report asks for an own-channel code: mailed to an address at the school’s own domain (only the domain is kept), or a public code to post on the school’s page; audited',
      })
      .input(identityAddCodeInput)
      .handler(({ context, input }) => addIdentityCode(context.principal, input, context.meta)),
    confirmCode: signedIn
      .route({ method: 'POST', path: '/identity-reports/codes/confirm', summary: 'Type back the mailed code (five tries); audited when confirmed' })
      .input(identityConfirmCodeInput)
      .handler(({ context, input }) => confirmIdentityCode(context.principal, input, context.meta)),
    checkCode: adminWithSecondFactor
      .route({ method: 'POST', path: '/identity-reports/codes/check', summary: 'An administrator with a verified second factor confirms seeing a public code on the school’s page; audited' })
      .input(identityCheckCodeInput)
      .handler(({ context, input }) => checkIdentityPageCode(context.principal, input, context.meta)),
  },
  // ADR 0089: the side of a person asked to vouch.
  identityVouches: {
    get: signedIn
      .route({ method: 'GET', path: '/identity-vouches/{id}', summary: 'A request to you to vouch for a member in an impersonation report; 404 for anyone else' })
      .input(identityVouchIdInput)
      .handler(({ context, input }) => getIdentityVouch(context.principal, input)),
    answer: signedIn
      .route({ method: 'POST', path: '/identity-vouches/answer', summary: 'Answer once (yes, no or not sure, with an optional note only the administrators read); audited' })
      .input(identityVouchAnswerInput)
      .handler(({ context, input }) => answerIdentityVouch(context.principal, input, context.meta)),
  },
  // M25 (docs/adr/0028-governance.md): governance. Succession, lineage dispute reports, appeals and
  // proposed changes to the shared archival records; every decision is a case of the review queue
  // (review.decide). Inactivity alone never transfers anything or marks anyone deceased.
  succession: {
    mine: signedIn
      .route({ method: 'GET', path: '/succession', summary: 'Your succession page: as an owner, your nomination, the verified students you may nominate and requests about you; as a nominee, the nominations you received and your requests' })
      .handler(({ context }) => successionMine(context.principal)),
    nominate: signedIn
      .route({
        method: 'POST',
        path: '/succession/nominate',
        summary: 'Nominate one of your verified students (with Premium Student or Professional Sifu) as your digital successor (Professional Sifu, or the owner of an organization with Federation); one live nomination; audited',
      })
      .input(nominateInput)
      .handler(({ context, input }) => nominateSuccessor(context.principal, input, context.meta)),
    answer: signedIn
      .route({ method: 'POST', path: '/succession/answer', summary: 'Accept or decline a nomination as a digital successor (the nominee only; 404 for anyone else); audited' })
      .input(answerNominationInput)
      .handler(({ context, input }) => answerNomination(context.principal, input, context.meta)),
    revoke: signedIn
      .route({ method: 'POST', path: '/succession/revoke', summary: 'Revoke your successor nomination; a pending succession request of it is closed (the owner only); audited' })
      .input(nominationIdInput)
      .handler(({ context, input }) => revokeNomination(context.principal, input, context.meta)),
    request: signedIn
      .route({
        method: 'POST',
        path: '/succession/request',
        summary:
          'As an accepted successor, ask the administrators to pass the owner’s administration to you, after a death you report or more than 180 days of inactivity, with evidence; opens a review; changes nothing by itself and never a life status; audited',
      })
      .input(successionRequestInput)
      .handler(({ context, input }) => requestSuccession(context.principal, input, context.meta)),
  },
  disputes: {
    relationships: signedIn
      .route({ method: 'GET', path: '/disputes/relationships/{slug}', summary: 'The public relationships of a public profile that can be reported as a lineage dispute' })
      .input(disputeSlugInput)
      .handler(({ context, input }) => reportableRelationships(context.principal, input)),
    report: signedIn
      .route({
        method: 'POST',
        path: '/disputes/report',
        summary: 'Report a public relationship as wrong, with grounds, details and evidence: a review case for the moderators; nothing changes on the report itself; one open report per relationship; audited',
      })
      .input(lineageReportInput)
      .handler(({ context, input }) => reportLineage(context.principal, input, context.meta)),
  },
  appeals: {
    create: signedIn
      .route({
        method: 'POST',
        path: '/appeals',
        summary: 'Appeal a decision of one of your cases (once per decision, within 30 days); another member of staff than the one who decided reviews it; audited',
      })
      .input(appealInput)
      .handler(({ context, input }) => appealDecision(context.principal, input, context.meta)),
  },
  records: {
    history: base
      .route({ method: 'GET', path: '/records/{slug}/history', summary: 'The change history of a public shared archival record: when, what changed and how (staff with a verified second factor also read the reasons)' })
      .input(recordSlugInput)
      .handler(({ context, input }) => recordHistory(context.principal, input)),
    proposeOptions: signedIn
      .route({ method: 'GET', path: '/records/{slug}/propose', summary: 'The current fields of a public shared archival record, for a proposed change' })
      .input(recordSlugInput)
      .handler(({ context, input }) => proposeOptions(context.principal, input)),
    propose: signedIn
      .route({
        method: 'POST',
        path: '/records/propose',
        summary: 'Propose a change to a public shared archival record with a reason (a change of the life status with evidence); an archivist decides; nothing changes until then; audited',
      })
      .input(proposeInput)
      .handler(({ context, input }) => proposeRecordChange(context.principal, input, context.meta)),
  },
  // M10a: the archival edit (plan §6.6): only an archivist edits a record kept by the platform or unclaimed.
  // ADR 0100: the books and articles catalogue. A work is entered once and tied to every profile it
  // concerns; an account ties works to its own profile, the archive's staff to records no account owns.
  bibliography: {
    library: base
      .route({ method: 'GET', path: '/bibliography/library', summary: 'One page of the public library: every work of the catalogue tied to a public person, newest first, with its public people; words, kind and language narrow it (30 a page)' })
      .input(libraryInput)
      .output(librarySchema)
      .handler(({ context, input }) => libraryCatalogue(context.principal, input)),
    setCover: signedIn
      .route({
        method: 'POST',
        path: '/bibliography/cover',
        summary:
          "Set a work's cover picture (multipart `entryId`, `file`: JPEG, PNG or WebP, at most 5 MB), replacing the old one: whoever may change the work's details; metadata removed, WebP renditions; audited",
      })
      .input(setCoverInput)
      .handler(({ context, input }) => setBibliographyCover(context.principal, input, context.meta)),
    removeCover: signedIn
      .route({ method: 'POST', path: '/bibliography/cover/remove', summary: "Remove a work's cover picture: whoever may change the work, or staff with a verified second factor with a reason sent to the account that entered it; audited" })
      .input(removeCoverInput)
      .handler(({ context, input }) => removeBibliographyCover(context.principal, input, context.meta)),
    search: signedIn
      .route({ method: 'GET', path: '/bibliography/search', summary: 'Works of the catalogue whose title, English title, authors or ISBN match the words (at most 10; removed works left out)' })
      .input(searchBibliographyInput)
      .handler(({ context, input }) => searchBibliography(context.principal, input)),
    add: signedIn
      .route({ method: 'POST', path: '/bibliography/add', summary: "Enter a new book or article and tie it to a profile: the account's own, or (archivists and administrators) a record no account owns, or, without a profile, the Library itself; refuses a second work with the same title and year unless allowDuplicate; audited" })
      .input(addBibliographyInput)
      .handler(({ context, input }) => addBibliographyEntry(context.principal, input, context.meta)),
    update: signedIn
      .route({ method: 'POST', path: '/bibliography/update', summary: "Change the details of a work (the account that entered it, or the archive's staff); every profile it is tied to shows the change; audited" })
      .input(updateBibliographyInput)
      .handler(({ context, input }) => updateBibliographyEntry(context.principal, input, context.meta)),
    tie: signedIn
      .route({ method: 'POST', path: '/bibliography/tie', summary: 'Tie a work of the catalogue to a profile, or change how it concerns the person (wrote it, about them, mentions them); audited' })
      .input(tieBibliographyInput)
      .handler(({ context, input }) => tieBibliographyEntry(context.principal, input, context.meta)),
    untie: signedIn
      .route({ method: 'POST', path: '/bibliography/untie', summary: 'Take a work off one profile; it stays in the catalogue; audited' })
      .input(untieBibliographyInput)
      .handler(({ context, input }) => untieBibliographyEntry(context.principal, input, context.meta)),
    remove: staffWithSecondFactor
      .route({ method: 'POST', path: '/bibliography/remove', summary: 'Take a work off every public page with a reason sent to the account that entered it (staff with a verified second factor); kept, never deleted; audited' })
      .input(removeBibliographyInput)
      .handler(({ context, input }) => removeBibliographyEntry(context.principal, input, context.meta)),
  },
  archive: {
    get: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive/{slug}', summary: 'A record for the archival edit, with its evidence (staff with a verified second factor)' })
      .input(archiveGetInput)
      .handler(({ context, input }) => getArchiveRecord(context.principal, input)),
    update: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive/update', summary: 'Edit a record kept by the platform or unclaimed with a required reason and optional evidence (an archivist or an administrator); audited' })
      .input(archiveUpdateInput)
      .handler(({ context, input }) => updateArchiveRecord(context.principal, input, context.meta)),
  },
  // M26 (docs/adr/0034-archive-editor.md): the archive editor: lineages, historical records and the
  // links between them with their sources (an archivist or an administrator with a verified second factor).
  archiveEditor: {
    lineages: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/lineages', summary: 'Every lineage with its root and the number of its links (an archivist or an administrator)' })
      .handler(({ context }) => listArchiveLineages(context.principal)),
    lineage: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/lineages/{slug}', summary: 'One lineage with its links, their years and sources (an archivist or an administrator)' })
      .input(archiveLineageInput)
      .handler(({ context, input }) => getArchiveLineage(context.principal, input)),
    createLineage: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/lineages/create', summary: 'Create a lineage: a name in Latin letters, a description and an optional root record, with a reason; audited' })
      .input(createLineageInput)
      .handler(({ context, input }) => createArchiveLineage(context.principal, input, context.meta)),
    updateLineage: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/lineages/update', summary: 'Rename a lineage, change its description or root, with a reason; audited' })
      .input(updateLineageInput)
      .handler(({ context, input }) => updateArchiveLineage(context.principal, input, context.meta)),
    search: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/records', summary: 'Records by any spelling of a name or by their address, public or not (an archivist or an administrator)' })
      .input(archiveSearchInput)
      .handler(({ context, input }) => searchArchiveRecords(context.principal, input)),
    createRecord: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/records/create',
        summary: 'Create a historical record kept by the platform: names in every script, life status, biography, optional evidence and a reason; private until a link is verified; audited',
      })
      .input(createRecordInput)
      .handler(({ context, input }) => createArchiveRecord(context.principal, input, context.meta)),
    addLink: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/links/add',
        summary:
          'Record a verified teacher-student link between two records kept by the platform, with the years, a required source and optional evidence; cycle and duplicate checks; public once both people are; audited. With taughtPart (a part of the system only, such as the long pole), records that part apart from the lineage instead: no cycle check, never in the tree',
      })
      .input(addLinkInput)
      .handler(({ context, input }) => addArchiveLink(context.principal, input, context.meta)),
    endLink: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/links/end', summary: 'End a link entered in the archive by mistake (revoked, never deleted), with a reason; audited' })
      .input(endLinkInput)
      .handler(({ context, input }) => endArchiveLink(context.principal, input, context.meta)),
    // Control panel 2026-11 (docs/adr/0042-archive-link-edit.md): correct a link in place.
    editLink: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/links/edit',
        summary: 'Correct the years or the source of a verified link the archive keeps, in place, with a reason (a member’s own link is refused); the status stays; audited',
      })
      .input(editLinkInput)
      .handler(({ context, input }) => editArchiveLink(context.principal, input, context.meta)),
    // Owner feedback 2026-12-11 (docs/adr/0092-archive-records-public.md): show a historical record
    // before its links, and give it photos and videos (no plan applies to a record without an owner).
    publishRecord: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/records/publish',
        summary: 'Show a record kept by the archive on the public pages before any of its links: only a record without an owner whose death is recorded; audited',
      })
      .input(publishRecordInput)
      .handler(({ context, input }) => publishArchiveRecord(context.principal, input, context.meta)),
    media: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/records/{slug}/media', summary: 'The photos and videos of a record, and whether this staff member may change them (an archivist or an administrator)' })
      .input(archiveMediaInput)
      .handler(({ context, input }) => archiveMedia(context.principal, input)),
    addPhoto: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/records/photos/add',
        summary:
          'Add a photo to a record kept by the archive (multipart `personId`, `file`: JPEG, PNG or WebP, at most 5 MB; optional `caption`): metadata removed, WebP renditions; the first becomes the profile photo; at most 100; audited',
      })
      .input(archiveAddPhotoInput)
      .handler(({ context, input }) => addArchivePhoto(context.principal, input, context.meta)),
    setProfilePhoto: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/records/photos/profile', summary: 'Make a photo of a record kept by the archive its profile photo; the previous one stays in the gallery; with `crop`, also choose its visible part (for the current profile photo too); audited' })
      .input(archiveSetProfilePhotoInput)
      .handler(({ context, input }) => setArchiveProfilePhoto(context.principal, input, context.meta)),
    setVideos: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/records/videos', summary: 'Replace the videos of a record kept by the archive, in order (a title and a YouTube or Vimeo address each, at most 20); audited' })
      .input(archiveSetVideosInput)
      .handler(({ context, input }) => setArchiveVideos(context.principal, input, context.meta)),
    // ADR 0095: the parts of the system a record learned and taught, apart from the lineage.
    parts: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/records/{slug}/parts', summary: 'The parts of the system (a weapon, a form) a record learned and taught, and whether this staff member may end each (an archivist or an administrator)' })
      .input(archivePartsInput)
      .handler(({ context, input }) => archiveParts(context.principal, input)),
    endPart: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/parts/end', summary: 'End a part of the system entered in the archive by mistake, with a reason (kept, never deleted); audited' })
      .input(endPartInput)
      .handler(({ context, input }) => endArchivePart(context.principal, input, context.meta)),
    // ADR 0100: the books and articles of a record, for the staff who keep the archive.
    bibliography: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/records/{slug}/bibliography', summary: 'The books and articles tied to a record, and whether this staff member may change them (an archivist or an administrator; a record no account owns)' })
      .input(archiveBibliographyInput)
      .handler(({ context, input }) => archiveBibliography(context.principal, input)),
    // ADR 0104: one work of the Library with its people, and the year, place and people of a photo.
    work: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/works/{entryId}', summary: 'One work of the catalogue with everyone it is tied to, and the profiles whose name one of its authors matches, to confirm (an archivist or an administrator)' })
      .input(archiveWorkInput)
      .handler(({ context, input }) => archiveWork(context.principal, input)),
    photo: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/photos/{photoId}', summary: 'A photo of a record with its caption, year, place and the people named in it, and whether this staff member may change them (an archivist or an administrator)' })
      .input(archivePhotoInput)
      .handler(({ context, input }) => archivePhoto(context.principal, input)),
    updatePhoto: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/photos/update', summary: 'Change the caption, the year and the place of a photo of a record kept by the archive; audited' })
      .input(archiveUpdatePhotoInput)
      .handler(({ context, input }) => updateArchivePhoto(context.principal, input, context.meta)),
    namePhotoPerson: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/photos/people/add', summary: 'Name a person in a photo of a record kept by the archive (at most 60); only public people are shown; audited' })
      .input(archivePhotoPersonInput)
      .handler(({ context, input }) => nameArchivePhotoPerson(context.principal, input, context.meta)),
    unnamePhotoPerson: staffWithSecondFactor
      .route({ method: 'POST', path: '/archive-editor/photos/people/remove', summary: 'Take a person off a photo of a record kept by the archive; audited' })
      .input(archivePhotoPersonInput)
      .handler(({ context, input }) => unnameArchivePhotoPerson(context.principal, input, context.meta)),
    // Tester feedback 2026-12-12 (docs/adr/0094-archive-ranks.md): the ranks of a record without an owner.
    ranks: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/records/{slug}/ranks', summary: 'The ranks the archive recorded on a record, the latest first, and whether this staff member may change them (an archivist or an administrator)' })
      .input(archiveRanksInput)
      .handler(({ context, input }) => archiveRanks(context.principal, input)),
    setRanks: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/records/ranks',
        summary:
          'Replace the ranks the archive records on a record without an owner (a rank, an optional date and description each, at most 10): a row with an id changes that rank, one without adds a rank, a saved rank left out is withdrawn; public on the profile as “Recorded by the archive”; audited',
      })
      .input(archiveSetRanksInput)
      .handler(({ context, input }) => setArchiveRanks(context.principal, input, context.meta)),
    // Tester feedback 2026-12-16 (docs/adr/0098-tester-feedback-1216.md): the teacher is not known.
    teacherUnknown: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/records/{slug}/teacher-unknown', summary: 'Whether a record is marked “teacher not known” (the lineage, the staff source and the public line), the lineages to choose from, and whether this staff member may change it' })
      .input(archiveTeacherUnknownInput)
      .handler(({ context, input }) => archiveTeacherUnknown(context.principal, input)),
    setTeacherUnknown: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/records/teacher-unknown',
        summary:
          'Mark a record without an owner “teacher not known” (a required source, an optional lineage and public source line), or clear the mark; refused while a teacher is on the record; the profile says so and the lineage view shows the person at the top of that lineage; audited',
      })
      .input(archiveSetTeacherUnknownInput)
      .handler(({ context, input }) => setArchiveTeacherUnknown(context.principal, input, context.meta)),
    // Journey review P2-10 (docs/adr/0086-archive-duplicates.md): one record entered twice becomes one.
    mergeRecord: staffWithSecondFactor
      .route({
        method: 'POST',
        path: '/archive-editor/records/merge',
        summary:
          'Merge a duplicate record kept by the archive into the kept one: its links, names and evidence move, a link both have ends, its address redirects to the kept record; members’ records are refused; audited',
      })
      .input(mergeRecordInput)
      .handler(({ context, input }) => mergeArchiveRecord(context.principal, input, context.meta)),
    // Control panel 2026-11 (docs/adr/0035-control-panel.md): the editor's working views, for thousands of records.
    overview: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/overview', summary: 'Every lineage with its people, generations, sourced share and last edit, searched and sorted, and the archive figures (an archivist or an administrator)' })
      .input(archiveOverviewInput)
      .handler(({ context, input }) => archiveOverview(context.principal, input)),
    people: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/people', summary: 'Every record, public or not, found by any spelling of a name, filtered, 50 a page (an archivist or an administrator)' })
      .input(archivePeopleInput)
      .handler(({ context, input }) => archivePeople(context.principal, input)),
    links: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/lineages/{slug}/links', summary: 'One lineage’s links filtered by status, missing source or years, generation and person, sorted, 50 a page (an archivist or an administrator)' })
      .input(archiveLinksInput)
      .handler(({ context, input }) => archiveLinks(context.principal, input)),
    tree: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/lineages/{slug}/tree', summary: 'One lineage as an outline: the root and the students of the open branches only (an archivist or an administrator)' })
      .input(archiveTreeInput)
      .handler(({ context, input }) => archiveTree(context.principal, input)),
    person: staffWithSecondFactor
      .route({ method: 'GET', path: '/archive-editor/lineages/{slug}/people/{person}', summary: 'One person in one lineage: their teachers and students there and their other lineages (an archivist or an administrator)' })
      .input(archivePersonInput)
      .handler(({ context, input }) => archivePerson(context.principal, input)),
  },
  // Review 2026-11 (docs/adr/0030-takedown-suspension-erasure.md): a staff take-down of a profile,
  // reversible; a moderator or an administrator with a verified second factor.
  moderation: {
    takeDown: moderatorWithSecondFactor
      .route({
        method: 'POST',
        path: '/moderation/take-down',
        summary:
          'Take a person record off every public page, with a reason the owner reads (a moderator or administrator; a self-kept, unclaimed, archive-kept or historical record); reversible; audited; the owner is told',
      })
      .input(takeDownInput)
      .handler(({ context, input }) => takeDownProfile(context.principal, input, context.meta)),
    restore: moderatorWithSecondFactor
      .route({
        method: 'POST',
        path: '/moderation/restore',
        summary: 'Put a taken-down record back, with a reason (a moderator or administrator); it returns to what the owner chose; audited; the owner is told',
      })
      .input(restoreInput)
      .handler(({ context, input }) => restoreProfile(context.principal, input, context.meta)),
  },
  // Review 2026-11: suspending and erasing an account (admin with a verified second factor).
  accounts: {
    // The control panel's list of accounts (docs/adr/0035-control-panel.md): read-only, a page at a time.
    list: adminWithSecondFactor
      .route({ method: 'GET', path: '/accounts/list', summary: 'Every account, a page at a time: search by address or name, filter by role and state, sort (admin with a verified second factor)' })
      .input(listAccountsInput)
      .handler(({ context, input }) => listAccounts(context.principal, input)),
    suspended: adminWithSecondFactor
      .route({ method: 'GET', path: '/accounts/suspended', summary: 'The accounts that are suspended now (admin with a verified second factor)' })
      .handler(({ context }) => listSuspended(context.principal)),
    suspend: adminWithSecondFactor
      .route({
        method: 'POST',
        path: '/accounts/suspend',
        summary:
          'Suspend an account with a reason: its sessions end at once and every later request and sign-in is refused; not your own account, not the last active administrator; no notice to the account; audited',
      })
      .input(suspendInput)
      .handler(({ context, input }) => suspendAccount(context.principal, input, context.meta)),
    unsuspend: adminWithSecondFactor
      .route({ method: 'POST', path: '/accounts/unsuspend', summary: 'Lift the suspension of an account, with a reason; audited' })
      .input(unsuspendInput)
      .handler(({ context, input }) => unsuspendAccount(context.principal, input, context.meta)),
    erase: adminWithSecondFactor
      .route({
        method: 'POST',
        path: '/accounts/erase',
        summary:
          'Erase an account for good (an administrator with a verified second factor, with a reason): its profile becomes an unclaimed record, everything that belongs to the person is removed or blanked, pending requests are withdrawn, and the account row stays only as a nameless tombstone while a record that must stay refers to it; not your own account, not a staff account; audited',
      })
      .input(eraseInput)
      .handler(({ context, input }) => eraseAccountAsAdmin(context.principal, input, context.meta)),
  },
  // M11: schools, the map and the lineage filter (plan §6.4). The public reads are POST, so a
  // visitor's search centre or map view stays out of URLs and proxy logs (as search.query).
  schools: {
    search: base
      .route({ method: 'POST', path: '/schools/search', summary: 'Public schools within a radius of a centre (nearest first, whole kilometres), or all of them; optionally only those whose instructors descend from a lineage root' })
      .input(schoolSearchInput)
      .output(schoolSearchSchema)
      .handler(({ context, input }) => schoolsSearch(context.principal, input)),
    inViewport: base
      .route({ method: 'POST', path: '/schools/in-viewport', summary: "Public schools inside the map's bounding box; city-only schools at their city's centre" })
      .input(schoolViewportInput)
      .output(schoolSearchSchema)
      .handler(({ context, input }) => schoolsInViewport(context.principal, input)),
    get: base
      .route({ method: 'GET', path: '/schools/{slug}', summary: "A public school's page: instructors, contact, forms and its location (exact or city only); 404 when not public" })
      .input(schoolSlugInput)
      .output(schoolPageSchema)
      .handler(({ context, input }) => schoolGet(context.principal, input)),
    sitemap: base
      .route({ method: 'GET', path: '/sitemap/schools', summary: 'The addresses of the public schools and when each last changed (the sitemap)' })
      .output(schoolSitemapSchema)
      .handler(() => schoolSitemap()),
    mine: base
      .route({ method: 'GET', path: '/schools/mine', summary: 'The schools the signed-in account listed, with their status and whether the pin shows' })
      .handler(({ context }) => mySchools(context.principal)),
    // Journey review P3-10 (docs/adr/0087-school-instructor-invite.md).
    answerInstructor: base
      .route({
        method: 'POST',
        path: '/schools/instructor-invitations/answer',
        summary: 'Accept or decline a school’s invitation to be listed as one of its instructors (the invited member only); audited',
      })
      .input(answerInstructorInput)
      .handler(({ context, input }) => answerInstructorInvitation(context.principal, input, context.meta)),
    // Tester feedback 2026-12-16 (docs/adr/0098-tester-feedback-1216.md): co-managers of a listing.
    setCoManager: base
      .route({
        method: 'POST',
        path: '/schools/co-managers',
        summary:
          'The listing account lets an instructor of its school (with their own account, listed or accepted) manage the listing with it, or takes that back: they edit it and its schedule, answer its trial lessons and confirm it; the plan stays the listing account’s; audited',
      })
      .input(setCoManagerInput)
      .handler(({ context, input }) => setSchoolCoManager(context.principal, input, context.meta)),
    edit: base
      .route({ method: 'GET', path: '/schools/mine/{id}', summary: "One of the account's own schools for the editor, with the review state, the upgrade offer and the cities (optionally those matching `city`)" })
      .input(schoolIdInput.extend({ city: schoolEditorInput.shape.city }))
      .handler(({ context, input }) => schoolEditor(context.principal, input)),
    options: base
      .route({ method: 'GET', path: '/schools/mine/new', summary: 'What the form for a new school offers: cities (optionally those matching `city`), instructors, forms, and whether a pin can be sent for review' })
      .input(schoolEditorInput.pick({ city: true }).optional())
      .handler(({ context, input }) => schoolEditor(context.principal, { city: input?.city })),
    create: signedIn
      .route({ method: 'POST', path: '/schools/create', summary: 'List a new school as a draft (a Sifu with a profile; the head instructor); only you see it' })
      .input(schoolCreateInput)
      .handler(({ context, input }) => createSchool(context.principal, input, context.meta)),
    update: signedIn
      .route({ method: 'POST', path: '/schools/update', summary: 'Edit your school; a listed school stays listed; last activity moves (D17)' })
      .input(schoolUpdateInput)
      .handler(({ context, input }) => updateSchool(context.principal, input, context.meta)),
    submit: signedIn
      .route({ method: 'POST', path: '/schools/submit', summary: 'Send a draft for the listing review (needs Professional Sifu, otherwise ENTITLEMENT_REQUIRED), or answer the reviewers' })
      .input(schoolIdInput)
      .handler(({ context, input }) => submitSchool(context.principal, input, context.meta)),
    confirm: signedIn
      .route({
        method: 'POST',
        path: '/schools/confirm',
        summary: 'Confirm that a listed school is current ("This listing is current"): last activity moves (D17) and the activity check starts again, which shows a hidden school while its other conditions hold (D18)',
      })
      .input(schoolIdInput)
      .handler(({ context, input }) => confirmSchool(context.principal, input, context.meta)),
    // M20: the activity check of the listed schools, for the moderators and administrators.
    adminList: staffWithSecondFactor
      .route({
        method: 'GET',
        path: '/admin/schools',
        summary: 'The listed schools with their activity check (current, awaiting confirmation from day 90, hidden from day 105), optionally one stage (moderator or admin with a verified second factor)',
      })
      .input(adminSchoolsInput.optional())
      .handler(({ context, input }) => adminSchools(context.principal, input ?? {})),
    // M21 (docs/adr/0024-trial-lessons.md): the schedule and fees, plain listing content (no plan gate).
    schedule: signedIn
      .route({ method: 'GET', path: '/schools/mine/{id}/schedule', summary: "The weekly schedule (in the school's zone) and the fees of one of your schools, for its editor; 404 for any other school" })
      .input(scheduleGetInput)
      .handler(({ context, input }) => schoolSchedule(context.principal, input)),
    updateSchedule: signedIn
      .route({
        method: 'POST',
        path: '/schools/schedule/update',
        summary:
          "Replace the weekly schedule of your school (at most 30 classes: weekday 1-7, start and end as HH:MM in the school's zone, a short label) and its fees (a short text, whether the first trial lesson is free); activity of the listing (D17); audited",
      })
      .input(scheduleUpdateInput)
      .handler(({ context, input }) => updateSchoolSchedule(context.principal, input, context.meta)),
    // M21: the school stats (counts per day only), a Professional Sifu entitlement.
    stats: signedIn
      .route({
        method: 'GET',
        path: '/schools/mine/{id}/stats',
        summary:
          'The last 12 weeks of one of your schools by ISO week: public page views, map pin or card opens, contact or website clicks and trial lesson requests, ending with the week of `weekOf` (YYYY-MM-DD; this week when left out) (Professional Sifu; otherwise no numbers and the upgrade offer); 404 for any other school',
      })
      .input(schoolStatsInput)
      .handler(({ context, input }) => schoolStats(context.principal, input)),
    track: base
      .route({
        method: 'POST',
        path: '/schools/track',
        summary:
          "Count one event of a public school (page_view, pin_open, contact_click) in today's counter; nothing about the visitor is kept; the listing account, staff and bot-like user agents are not counted",
      })
      .input(schoolTrackInput)
      .handler(({ context, input }) => trackSchoolEvent(context.principal, input, context.meta)),
  },
  // M21 (docs/adr/0024-trial-lessons.md): trial lesson requests. Only the sender, the school's
  // listing account and the admins of its linked organizations read one; never a public answer.
  trial: {
    options: base
      .route({
        method: 'GET',
        path: '/trial-lessons/options/{slug}',
        summary: "What the trial lesson form of a public school offers: whether you may send a request now (and why not), and the name and contact the school would see; 404 when the school is not public",
      })
      .input(trialOptionsInput)
      .handler(({ context, input }) => trialOptions(context.principal, input)),
    request: signedIn
      .route({
        method: 'POST',
        path: '/trial-lessons/request',
        summary:
          'Ask a public school for a trial lesson: preferred days or times and a message (both optional), and the contact the school may use (your e-mail, or a phone you give); one open request per school, at most 5 a day, never your own school; the school is told; audited',
      })
      .input(trialRequestInput)
      .handler(({ context, input }) => requestTrial(context.principal, input, context.meta)),
    mine: signedIn
      .route({ method: 'GET', path: '/trial-lessons/mine', summary: 'Your own trial lesson requests, the newest first, with their state and the school’s reply' })
      .handler(({ context }) => myTrialInquiries(context.principal)),
    inbox: signedIn
      .route({
        method: 'GET',
        path: '/schools/mine/{schoolId}/trial-lessons',
        summary: "The trial lesson requests of a school you listed, or of a school linked to an organization you administer, with each sender's name and chosen contact; optionally one `status`; 404 for anyone else",
      })
      .input(trialInboxInput)
      .handler(({ context, input }) => trialInbox(context.principal, input)),
    answer: signedIn
      .route({ method: 'POST', path: '/trial-lessons/answer', summary: 'Mark an open request answered, with an optional short reply the sender is told; audited' })
      .input(trialAnswerInput)
      .handler(({ context, input }) => answerTrial(context.principal, input, context.meta)),
    decline: signedIn
      .route({ method: 'POST', path: '/trial-lessons/decline', summary: 'Decline an open request, with an optional reason the sender is told; audited' })
      .input(trialDeclineInput)
      .handler(({ context, input }) => declineTrial(context.principal, input, context.meta)),
    close: signedIn
      .route({ method: 'POST', path: '/trial-lessons/close', summary: 'Close an open or answered request; the sender is not told; audited' })
      .input(trialCloseInput)
      .handler(({ context, input }) => closeTrial(context.principal, input, context.meta)),
    // Review 2026-11 (docs/adr/0032-retention-and-withdrawal.md): the sender takes their request back.
    withdraw: signedIn
      .route({
        method: 'POST',
        path: '/trial-lessons/withdraw',
        summary: 'Withdraw your own open trial lesson request: its state becomes withdrawn and your name, contact, times and message are removed at once; the school is not told; audited',
      })
      .input(trialWithdrawInput)
      .handler(({ context, input }) => withdrawTrial(context.principal, input, context.meta)),
  },
  // M22 (docs/adr/0025-billing.md): paid plans, in test mode unless the owner turns BILLING_LIVE on
  // (docs/adr/0106-billing-live-readiness.md); until then no real charge is ever made. The
  // provider's events arrive at POST /api/billing/webhook (a route handler outside this contract:
  // the provider calls it and signs every body). An account reaches only its own subscription.
  billing: {
    mine: signedIn
      .route({
        method: 'GET',
        path: '/billing',
        summary:
          'Your plan and its subscription in test mode: the status, the renewal or end date, whether it is cancelled at the period end, the payment history, and the paid plans you may choose (proposed prices, not final); `checkout` names a checkout of yours to report on',
      })
      .input(billingMineInput)
      .handler(({ context, input }) => myBilling(context.principal, input)),
    checkout: signedIn
      .route({
        method: 'POST',
        path: '/billing/checkout',
        summary:
          'Start a test-mode checkout for the paid plan of your account type (`planCode`, `interval` month or year where the plan has one); a confirmed e-mail address, no live subscription; returns the provider page to open; no real charge; audited',
      })
      .input(checkoutInput)
      .handler(({ context, input }) => startCheckout(context.principal, input, context.meta)),
    testCheckout: signedIn
      .route({
        method: 'GET',
        path: '/billing/test-checkout/{checkoutId}',
        summary: "One of your open checkouts on the test provider's checkout page: the plan, the proposed price and the test cards; 404 for anyone else's",
      })
      .input(checkoutIdInput)
      .handler(({ context, input }) => testCheckout(context.principal, input)),
    testPay: signedIn
      .route({
        method: 'POST',
        path: '/billing/test-checkout/pay',
        summary:
          'Pay one of your open checkouts on the test provider with a test card (`succeeds`, `declines` or `fails_at_renewal`; never a card number); the plan starts when the signed event is applied; a declined card changes nothing; test provider only',
      })
      .input(testPayInput)
      .handler(({ context, input }) => testPay(context.principal, input, context.meta)),
    cancel: signedIn
      .route({ method: 'POST', path: '/billing/cancel', summary: 'Cancel your subscription at the end of the paid period: the plan stays until then and does not renew; nothing is deleted; audited' })
      .input(subscriptionIdInput)
      .handler(({ context, input }) => cancelSubscription(context.principal, input, context.meta)),
    resume: signedIn
      .route({ method: 'POST', path: '/billing/resume', summary: 'Take back a cancellation at the period end while the period runs: the subscription renews again; audited' })
      .input(subscriptionIdInput)
      .handler(({ context, input }) => resumeSubscription(context.principal, input, context.meta)),
    // ADR 0106: another card, and the provider's page of a paid invoice.
    replaceCard: signedIn
      .route({
        method: 'POST',
        path: '/billing/replace-card',
        summary:
          "Give another card for your subscription (or of an organization you own): returns the provider's page to open, which charges nothing by itself; an unpaid renewal is then tried with the new card; no card data passes through this API; audited",
      })
      .input(subscriptionIdInput)
      .handler(({ context, input }) => replaceCard(context.principal, input, context.meta)),
    receipt: signedIn
      .route({
        method: 'GET',
        path: '/billing/invoices/{invoiceId}/receipt',
        summary: "The provider's page of one of your paid invoices (or of an organization you own), with its receipt; 404 for anyone else's; 409 where the provider has none (the test provider)",
      })
      .input(invoiceIdInput)
      .handler(({ context, input }) => receiptPage(context.principal, input)),
    // M23 (docs/adr/0026-federation-billing.md): an organization's billing, a change of plan or
    // billing period, and taking back a scheduled change.
    organization: signedIn
      .route({
        method: 'GET',
        path: '/billing/organizations/{organizationId}',
        summary:
          "An organization's Federation plan in test mode, for its admins: its trial, its subscription, the payment history and, for an owner, monthly or yearly Federation to choose (proposed prices, not final); 404 for anyone else",
      })
      .input(organizationBillingInput)
      .handler(({ context, input }) => organizationBilling(context.principal, input)),
    changePlan: signedIn
      .route({
        method: 'POST',
        path: '/billing/change-plan',
        summary:
          'Change the plan or billing period of your subscription (or of an organization you own): an upgrade (monthly to yearly, or a higher plan) takes effect now with proration; a downgrade at the end of the period; asking for the current plan takes back a scheduled change; no real charge; audited',
      })
      .input(changePlanInput)
      .handler(({ context, input }) => changeSubscriptionPlan(context.principal, input, context.meta)),
    cancelChange: signedIn
      .route({ method: 'POST', path: '/billing/cancel-change', summary: 'Take back a change of plan or billing period scheduled for the end of the period; audited' })
      .input(subscriptionIdInput)
      .handler(({ context, input }) => cancelPlanChange(context.principal, input, context.meta)),
    adminList: adminWithSecondFactor
      .route({ method: 'GET', path: '/admin/billing', summary: 'Subscriptions in test mode, newest first, with their status and account type (admin with a verified second factor; read-only)' })
      .input(billingAdminListInput)
      .handler(({ context, input }) => adminBillingList(context.principal, input)),
    adminGet: adminWithSecondFactor
      .route({
        method: 'GET',
        path: '/admin/billing/{subscriptionId}',
        summary: 'One subscription with its provider event history (ids, types, times and outcomes; never card data) and its invoices (admin with a verified second factor; read-only)',
      })
      .input(subscriptionIdInput)
      .handler(({ context, input }) => adminBillingGet(context.principal, input)),
    testClock: adminWithSecondFactor
      .route({
        method: 'POST',
        path: '/admin/billing/test-clock',
        summary:
          "Move the test provider's clock of one subscription to the end of its period or of its grace period, so its renewal, failed payment or end happens now (test provider only; admin with a verified second factor; audited)",
      })
      .input(testClockInput)
      .handler(({ context, input }) => moveTestClock(context.principal, input, context.meta)),
  },
  // M23 (docs/adr/0026-federation-billing.md; specification §10.2): Federation trials without a card,
  // set up by an administrator with a verified second factor.
  federationTrials: {
    adminGet: adminWithSecondFactor
      .route({ method: 'GET', path: '/admin/organizations/{organizationId}/trial', summary: "An organization's Federation trial and whether one can be started (administrator with a verified second factor)" })
      .input(adminTrialInput)
      .handler(({ context, input }) => adminFederationTrial(context.principal, input)),
    start: adminWithSecondFactor
      .route({
        method: 'POST',
        path: '/admin/organizations/trial/start',
        summary:
          'Start a Federation trial without a card for an approved federation that has no Federation and had no trial: 6 or 12 months (12 unless chosen), with a reason; its admins are told; audited',
      })
      .input(startTrialInput)
      .handler(({ context, input }) => startFederationTrial(context.principal, input, context.meta)),
    end: adminWithSecondFactor
      .route({ method: 'POST', path: '/admin/organizations/trial/end', summary: 'End a running Federation trial now, with a reason: its grant is revoked, nothing is deleted; audited' })
      .input(endTrialInput)
      .handler(({ context, input }) => endFederationTrial(context.principal, input, context.meta)),
  },
  // Review 2026-11-13 (ADR 0088): nobody is attached to someone else's content without agreeing.
  // The named account answers its own requests; the archive team decides for people without one.
  naming: {
    mine: signedIn
      .route({ method: 'GET', path: '/naming/mine', summary: 'Requests to list the signed-in account (its person, the organizations it administers, its address) as a member, instructor, examiner, issuer or admin' })
      .handler(({ context }) => namingMine(context.principal)),
    answer: signedIn
      .route({ method: 'POST', path: '/naming/answer', summary: 'Accept (the attachment is made) or decline a request naming the signed-in account (audited)' })
      .input(answerNamingInput)
      .handler(({ context, input }) => answerNaming(context.principal, input, context.meta)),
    queue: staffWithSecondFactor
      .route({ method: 'GET', path: '/admin/naming', summary: 'Requests naming people without an account, for the archive team (archivist or admin with a verified second factor)' })
      .handler(({ context }) => namingQueue(context.principal)),
    review: staffWithSecondFactor
      .route({ method: 'POST', path: '/admin/naming/review', summary: 'Approve (the attachment is made) or decline a request naming a person without an account, with an optional reason (audited)' })
      .input(reviewNamingInput)
      .handler(({ context, input }) => reviewNaming(context.principal, input, context.meta)),
  },
  // M15: organizations (docs/adr/0018-organizations.md). The public reads give public DTOs only;
  // an organization's admin reaches only the organizations they administer (404 for any other).
  organizations: {
    list: base
      .route({ method: 'GET', path: '/organizations', summary: 'Approved organizations: name, kind and country' })
      .output(organizationListSchema)
      .handler(() => organizationsList()),
    mine: base
      .route({ method: 'GET', path: '/organizations/mine', summary: 'The organizations the signed-in account administers, their approval and plan, and whether it may apply' })
      .handler(({ context }) => myOrganizations(context.principal)),
    options: base
      .route({ method: 'GET', path: '/organizations/apply', summary: 'What the application form offers: countries and kinds of organization' })
      .handler(({ context }) => applicationOptions(context.principal)),
    schoolLinks: base
      .route({ method: 'GET', path: '/organizations/school-links', summary: 'The organization links the schools of the signed-in account were asked for or accepted' })
      .handler(({ context }) => mySchoolLinks(context.principal)),
    manage: base
      .route({ method: 'GET', path: '/organizations/mine/{organizationId}', summary: 'One organization the account administers: approval, plan, details, admins, members, schools, its application (404 for any other)' })
      .input(organizationIdInput)
      .handler(({ context, input }) => manageOrganization(context.principal, input)),
    get: base
      .route({ method: 'GET', path: '/organizations/{slug}', summary: "An approved organization's public page: public members and public schools by city; 404 when not approved" })
      .input(organizationSlugInput)
      .output(organizationPageSchema)
      .handler(({ context, input }) => organizationGet(context.principal, input)),
    apply: signedIn
      .route({ method: 'POST', path: '/organizations/apply', summary: 'Apply for an organization: official name, kind, leader, website, country, number of schools and an optional private document; opens a review case' })
      .input(organizationApplyInput)
      .handler(({ context, input }) => applyOrganization(context.principal, input, context.meta)),
    update: signedIn
      .route({ method: 'POST', path: '/organizations/update', summary: "Edit your organization: a pending one edits its application, an approved one its website, leader and number of schools" })
      .input(organizationUpdateInput)
      .handler(({ context, input }) => updateOrganization(context.principal, input, context.meta)),
    addAdmin: signedIn
      .route({ method: 'POST', path: '/organizations/admins/add', summary: 'An owner adds an existing account as an admin of an approved organization (audited)' })
      .input(addAdminInput)
      .handler(({ context, input }) => addOrganizationAdmin(context.principal, input, context.meta)),
    removeAdmin: signedIn
      .route({ method: 'POST', path: '/organizations/admins/remove', summary: 'An owner removes an admin, or an admin leaves (audited); an owner stays' })
      .input(removeAdminInput)
      .handler(({ context, input }) => removeOrganizationAdmin(context.principal, input, context.meta)),
    addMember: signedIn
      .route({ method: 'POST', path: '/organizations/members/add', summary: 'List a public person as a member (needs approval and the Federation plan); never creates or verifies a teaching relationship' })
      .input(addMemberInput)
      .handler(({ context, input }) => addOrganizationMember(context.principal, input, context.meta)),
    endMember: signedIn
      .route({ method: 'POST', path: '/organizations/members/end', summary: 'End a membership today; it stays as history (needs approval and the Federation plan)' })
      .input(endMemberInput)
      .handler(({ context, input }) => endOrganizationMember(context.principal, input, context.meta)),
    withdrawRequest: signedIn
      .route({ method: 'POST', path: '/organizations/requests/withdraw', summary: "Take back a member request that waits, or (an owner) an administrator invitation (review 2026-11-13)" })
      .input(withdrawNamingInput)
      .handler(({ context, input }) => withdrawOrganizationRequest(context.principal, input, context.meta)),
    requestSchool: signedIn
      .route({ method: 'POST', path: '/organizations/schools/request', summary: "Ask a public school to link to the organization; the school's account accepts or refuses (needs approval and the Federation plan)" })
      .input(requestSchoolInput)
      .handler(({ context, input }) => requestOrganizationSchool(context.principal, input, context.meta)),
    answerSchoolLink: signedIn
      .route({ method: 'POST', path: '/organizations/schools/answer', summary: "The school's account accepts or refuses an organization's link; the school and its pin do not change" })
      .input(answerSchoolLinkInput)
      .handler(({ context, input }) => answerSchoolLink(context.principal, input, context.meta)),
    endSchoolLink: signedIn
      .route({ method: 'POST', path: '/organizations/schools/end', summary: 'End a school link, from either side (the school and its pin do not change)' })
      .input(linkIdInput)
      .handler(({ context, input }) => endSchoolLink(context.principal, input, context.meta)),
    adminList: adminWithSecondFactor
      .route({ method: 'GET', path: '/admin/organizations', summary: 'The organizations with their approval and their plan, apart; searched, filtered by approval and plan, paged (admin with a verified second factor)' })
      .input(adminOrganizationsInput)
      .handler(({ context, input }) => adminOrganizations(context.principal, input)),
    adminGet: adminWithSecondFactor
      .route({ method: 'GET', path: '/admin/organizations/{organizationId}', summary: 'One organization with its plan grants (admin with a verified second factor)' })
      .input(adminOrganizationInput)
      .handler(({ context, input }) => adminOrganization(context.principal, input)),
    grant: adminWithSecondFactor
      .route({ method: 'POST', path: '/admin/organizations/grant', summary: 'Give an approved organization a test or complimentary Federation plan with a reason, start and end (admin, audited; never charged)' })
      .input(organizationGrantInput)
      .handler(({ context, input }) => grantOrganizationPlan(context.principal, input, context.meta)),
    revokeGrant: adminWithSecondFactor
      .route({ method: 'POST', path: '/admin/organizations/revoke-grant', summary: "Revoke an organization's plan with a reason (admin, audited); members, school links and the public page stay" })
      .input(organizationRevokeInput)
      .handler(({ context, input }) => revokeOrganizationPlan(context.principal, input, context.meta)),
  },
  // M24: organization tools (docs/adr/0027-organization-tools.md): the bulk import, the analytics,
  // the heatmap and the separation rules. Every procedure checks the account itself; another
  // organization's import, claim or numbers are 404, the same answer as for none.
  organizationTools: {
    imports: base
      .route({ method: 'GET', path: '/organizations/mine/{organizationId}/imports', summary: "The organization's bulk imports, newest first, and the template's columns (its admins only)" })
      .input(importListInput)
      .handler(({ context, input }) => listImports(context.principal, input)),
    importGet: base
      .route({ method: 'GET', path: '/organizations/mine/{organizationId}/imports/{importId}', summary: 'One import with its rows and their errors; the parsed fields only while the preview is open' })
      .input(importIdInput)
      .handler(({ context, input }) => getImport(context.principal, input)),
    importPreview: signedIn
      .route({ method: 'POST', path: '/organizations/imports/preview', summary: 'Check a CSV file of the template (base64) row by row and keep the preview for 24 hours; nothing is imported yet (approval and the Federation plan)' })
      .input(importPreviewInput)
      .handler(({ context, input }) => previewImport(context.principal, input, context.meta)),
    importCommit: signedIn
      .route({ method: 'POST', path: '/organizations/imports/commit', summary: "Import a preview's valid rows: private, unclaimed records, memberships and teacher claims that are never verified relationships (audited)" })
      .input(importIdInput)
      .handler(({ context, input }) => commitImport(context.principal, input, context.meta)),
    importDiscard: signedIn
      .route({ method: 'POST', path: '/organizations/imports/discard', summary: 'End a preview without importing anything; its rows are cleared (audited)' })
      .input(importIdInput)
      .handler(({ context, input }) => discardImport(context.principal, input, context.meta)),
    claimLinks: base
      .route({
        method: 'GET',
        path: '/organizations/mine/{organizationId}/claim-links',
        summary: 'The members your imports created whose records are still unclaimed, each with its claim link to pass on yourself (ADR 0074; its admins only, approved with Federation)',
      })
      .input(claimLinksInput)
      .handler(({ context, input }) => listClaimLinks(context.principal, input)),
    makeClaimLinks: signedIn
      .route({ method: 'POST', path: '/organizations/claim-links/make', summary: 'Make a claim link for every imported, unclaimed member without one; WingChunRoots sends nothing (audited, counts only)' })
      .input(claimLinksInput)
      .handler(({ context, input }) => makeClaimLinks(context.principal, input, context.meta)),
    replaceClaimLink: signedIn
      .route({ method: 'POST', path: '/organizations/claim-links/replace', summary: 'A new claim link for one imported member; the old one stops working (audited)' })
      .input(replaceClaimLinkInput)
      .handler(({ context, input }) => replaceClaimLink(context.principal, input, context.meta)),
    claims: base
      .route({ method: 'GET', path: '/organizations/mine/{organizationId}/claims', summary: "The organization's teacher claims from its imports: claimed by the organization, never verified (its admins only)" })
      .input(claimsInput)
      .handler(({ context, input }) => organizationClaims(context.principal, input)),
    withdrawClaim: signedIn
      .route({ method: 'POST', path: '/organizations/claims/withdraw', summary: "Withdraw one of the organization's teacher claims (audited)" })
      .input(withdrawClaimInput)
      .handler(({ context, input }) => withdrawClaim(context.principal, input, context.meta)),
    analytics: base
      .route({ method: 'GET', path: '/organizations/mine/{organizationId}/analytics', summary: "Counts of the organization's own members, schools, public verification states and claims, by country, city and month (Federation plan)" })
      .input(insightsInput)
      .handler(({ context, input }) => organizationAnalytics(context.principal, input)),
    heatmap: base
      .route({ method: 'GET', path: '/organizations/mine/{organizationId}/heatmap', summary: "The density of the organization's linked schools in squares of 1°, at their cities' centres; squares under 3 schools are counted by country only (Federation plan)" })
      .input(insightsInput)
      .handler(({ context, input }) => organizationHeatmap(context.principal, input)),
    memberships: base
      .route({ method: 'GET', path: '/organizations/memberships', summary: "The signed-in account's own memberships, what each organization records about it, and the separation rules" })
      .handler(({ context }) => myMemberships(context.principal)),
    leave: signedIn
      .route({ method: 'POST', path: '/organizations/memberships/leave', summary: "End your own membership today; the organization's fields and claims about you go, your teachers, students and profile stay (audited)" })
      .input(leaveInput)
      .handler(({ context, input }) => leaveOrganization(context.principal, input, context.meta)),
  },
  // M17: the event calendar (docs/adr/0020-events.md). The public reads give public DTOs only
  // (v_public_event); an event is changed and cancelled only by its organizer, removed by staff.
  events: {
    list: base
      .route({
        method: 'GET',
        path: '/events',
        summary: 'Upcoming (still running or later) or past events, by start; filters: country, kind, online or in person, a person or a school; 20 per page',
      })
      .input(eventsListInput)
      .output(eventListSchema)
      .handler(({ context, input }) => eventsList(context.principal, input)),
    mine: signedIn
      .route({
        method: 'GET',
        path: '/events/mine',
        summary: "Your events and the organizations' you administer, your plan's monthly allowance (in each event's own time zone) and, at the limit, the upgrade offer",
      })
      .handler(({ context }) => myEvents(context.principal)),
    editor: signedIn
      .route({ method: 'GET', path: '/events/editor', summary: 'What the event form offers: kinds, cities, your listed schools, public people to name as instructors, time zones; with `id`, your event to edit (404 for any other)' })
      .input(eventEditorInput)
      .handler(({ context, input }) => eventEditor(context.principal, input)),
    get: base
      .route({ method: 'GET', path: '/events/{slug}', summary: "An event's public page: dates in its own time zone, city or online, organizer and instructors who are public, school, poster; 404 for a removed one" })
      .input(eventSlugInput)
      .output(eventPageSchema)
      .handler(({ context, input }) => eventGet(context.principal, input)),
    create: signedIn
      .route({
        method: 'POST',
        path: '/events/create',
        summary:
          'Publish an event at once, as your Sifu account or (`organizationId`) an approved organization you administer: Professional Sifu up to 3 a month (in the event\'s time zone), an organization with Federation without a limit (ENTITLEMENT_REQUIRED otherwise); notifies Premium Students of the teachers; audited',
      })
      .input(eventCreateInput)
      .handler(({ context, input }) => createEvent(context.principal, input, context.meta)),
    update: signedIn
      .route({ method: 'POST', path: '/events/update', summary: 'Change your event (a move to another month is checked against that month\'s allowance); audited' })
      .input(eventUpdateInput)
      .handler(({ context, input }) => updateEvent(context.principal, input, context.meta)),
    cancel: signedIn
      .route({ method: 'POST', path: '/events/cancel', summary: 'Cancel your event with an optional public note: it stays shown as Cancelled; notifies Premium Students of the teachers; audited' })
      .input(eventCancelInput)
      .handler(({ context, input }) => cancelEvent(context.principal, input, context.meta)),
    remove: staffWithSecondFactor
      .route({ method: 'POST', path: '/events/remove', summary: 'Remove an event with a reason kept in the audit log (staff with a verified second factor): 404 everywhere after' })
      .input(eventRemoveInput)
      .handler(({ context, input }) => removeEvent(context.principal, input, context.meta)),
    uploadPoster: signedIn
      .route({
        method: 'POST',
        path: '/events/poster/upload',
        summary: "Upload or replace your event's poster (multipart `id`, `file`: JPEG, PNG or WebP, at most 5 MB): metadata and location removed, stored as WebP squares and the whole image; apart from every gallery; audited",
      })
      .input(eventPosterUploadInput)
      .handler(({ context, input }) => uploadEventPoster(context.principal, input, context.meta)),
    removePoster: signedIn
      .route({ method: 'POST', path: '/events/poster/remove', summary: "Remove your event's poster; audited" })
      .input(eventIdInput)
      .handler(({ context, input }) => removeEventPoster(context.principal, input, context.meta)),
  },
  // M19: the training passport (docs/adr/0022-passport.md). passport.get gives the public DTO only
  // (public entries of public people, as the plan of the passport's account shows them); the
  // teacher or the issuing organization records, the student decides what is public.
  passport: {
    get: base
      .route({
        method: 'GET',
        path: '/passport/{slug}',
        summary:
          "A public person's training passport as their plan shows it: the current rank, the teachers with their periods and the year training began; on Premium Student and Professional Sifu also the timeline of examinations, forms and skills, certificates and events. Public entries only; 404 for a person who is not public",
      })
      .input(passportSlugInput)
      .output(passportSchema)
      .handler(({ context, input }) => passportGet(context.principal, input)),
    mine: signedIn
      .route({
        method: 'GET',
        path: '/passport/mine',
        summary: 'Your own passport: every entry with its visibility, whether your profile shows it on your plan, proposed corrections, certificates and, where entries are kept but hidden by the plan, the upgrade offer',
      })
      .handler(({ context }) => myPassport(context.principal)),
    students: signedIn
      .route({
        method: 'GET',
        path: '/passport/students',
        summary:
          'The students you record for (your established students, and members of the approved organizations you administer); with `personId`, their entries you may see and change and your past events for attendance',
      })
      .input(passportStudentsInput)
      .handler(({ context, input }) => passportStudents(context.principal, input)),
    addRank: signedIn
      .route({
        method: 'POST',
        path: '/passport/rank/add',
        summary:
          "Record a rank for your student (their teacher, while the relationship is verified) or for a member of an organization you administer (`organizationId`); never your own; the student is told; audited",
      })
      .input(addRankInput)
      .handler(({ context, input }) => addRank(context.principal, input, context.meta)),
    addExam: signedIn
      .route({ method: 'POST', path: '/passport/exam/add', summary: 'Record an examination: date (as precise as known), the awarded rank, optionally the examiner (a person of the archive) and the organization; as for addRank' })
      .input(addExamInput)
      .handler(({ context, input }) => addExam(context.principal, input, context.meta)),
    addSkill: signedIn
      .route({ method: 'POST', path: '/passport/skill/add', summary: 'Record a form or skill, learning or approved; as for addRank' })
      .input(addSkillInput)
      .handler(({ context, input }) => addSkill(context.principal, input, context.meta)),
    recordGrading: signedIn
      .route({
        method: 'POST',
        path: '/passport/grading',
        summary:
          'Record one grading for up to 50 students at once (ADR 0072): the awarded rank, the date, optionally the examiner and the organization; each student gets the examination and, unless `alsoRank` is false, the rank; each checked as for addExam, all or nothing; each student is told; audited',
      })
      .input(recordGradingInput)
      .handler(({ context, input }) => recordGrading(context.principal, input, context.meta)),
    setLadder: signedIn
      .route({
        method: 'POST',
        path: '/passport/ladder',
        summary: 'Set your rank ladder (ADR 0072): up to 30 ranks in order, offered as the pick list where you record a rank; an empty list clears it; audited',
      })
      .input(setLadderInput)
      .handler(({ context, input }) => setLadder(context.principal, input, context.meta)),
    updateEntry: signedIn
      .route({
        method: 'POST',
        path: '/passport/entry/update',
        summary: 'Change a rank, examination or skill you recorded (settles a proposed correction); the student sends only `correction`, which tells whoever recorded it; audited',
      })
      .input(updateEntryInput)
      .handler(({ context, input }) => updateEntry(context.principal, input, context.meta)),
    withdrawEntry: signedIn
      .route({ method: 'POST', path: '/passport/entry/withdraw', summary: 'Withdraw an entry you recorded: kept, shown to nobody; audited' })
      .input(withdrawEntryInput)
      .handler(({ context, input }) => withdrawEntry(context.principal, input, context.meta)),
    setVisibility: signedIn
      .route({ method: 'POST', path: '/passport/entry/visibility', summary: 'Make an entry of your own passport private or public; audited' })
      .input(setVisibilityInput)
      .handler(({ context, input }) => setVisibility(context.principal, input, context.meta)),
    setRankPhotos: signedIn
      .route({
        method: 'POST',
        path: '/passport/rank/photos',
        summary:
          'Put up to 3 photos of your own gallery on one of your ranks, in order; an empty list takes them off (Premium Student or Professional Sifu; ADR 0046); shown with the rank where your passport is shown; audited',
      })
      .input(setRankPhotosInput)
      .handler(({ context, input }) => setRankPhotos(context.principal, input, context.meta)),
    uploadCertificate: signedIn
      .route({
        method: 'POST',
        path: '/passport/certificate/upload',
        summary:
          'Upload a scanned certificate to your passport (multipart `file`: JPEG, PNG or WebP, at most 5 MB; `title`, `date`, `visibility`, private by default): metadata and location removed, kept in the private store, at most 20; a scanned document, not a certificate this platform issues; audited',
      })
      .input(certificateUploadInput)
      .handler(({ context, input }) => uploadCertificate(context.principal, input, context.meta)),
    removeCertificate: signedIn
      .route({ method: 'POST', path: '/passport/certificate/remove', summary: 'Remove a certificate of your passport: its files are deleted, the record kept; audited' })
      .input(certificateIdInput)
      .handler(({ context, input }) => removeCertificate(context.principal, input, context.meta)),
    markAttendance: signedIn
      .route({ method: 'POST', path: '/passport/attendance/mark', summary: 'Mark your own established students as attending a past event you organized or taught at; once per event and student; audited' })
      .input(markAttendanceInput)
      .handler(({ context, input }) => markAttendance(context.principal, input, context.meta)),
    // ADR 0046: a student's claim of attendance, confirmed or refused by the event's organizer.
    claimable: signedIn
      .route({
        method: 'GET',
        path: '/passport/attendance/claimable',
        summary: 'The past published events you may say you attended (on a plan with the full passport), newest first, and how many of your requests wait for organizers',
      })
      .handler(({ context }) => attendanceClaimable(context.principal)),
    claimAttendance: signedIn
      .route({
        method: 'POST',
        path: '/passport/attendance/claim',
        summary:
          "Say you attended a past event (Premium Student or Professional Sifu): the request shows only in your own passport until the organizer, an instructor or an admin of the organizing organization confirms it; at most 20 waiting; the organizer is told; audited",
      })
      .input(claimAttendanceInput)
      .handler(({ context, input }) => claimAttendance(context.principal, input, context.meta)),
    attendanceClaims: signedIn
      .route({ method: 'GET', path: '/passport/attendance/claims', summary: 'The attendance requests waiting on events you organized or taught at, or that an organization you administer organized; oldest first' })
      .handler(({ context }) => attendanceClaims(context.principal)),
    decideAttendance: signedIn
      .route({
        method: 'POST',
        path: '/passport/attendance/decide',
        summary: "Confirm (`approve`) or refuse (`refuse`) a student's attendance request on your event: a confirmed one joins their passport, a refused one is kept and shown to nobody; the student is told; audited",
      })
      .input(decideAttendanceInput)
      .handler(({ context, input }) => decideAttendanceClaim(context.principal, input, context.meta)),
    remove: staffWithSecondFactor
      .route({ method: 'POST', path: '/passport/remove', summary: 'Remove any passport entry with a reason kept in the audit log and sent to its owner (staff with a verified second factor)' })
      .input(passportRemoveInput)
      .handler(({ context, input }) => removePassportEntry(context.principal, input, context.meta)),
  },
  places: {
    search: base
      .route({ method: 'GET', path: '/places/search', summary: 'Cities of the GeoNames extract (CC BY 4.0) by any spelling, the larger first' })
      .input(placeSearchInput)
      .output(placeSearchSchema)
      .handler(({ context, input }) => placesSearch(context.principal, input)),
    // Role replay 2026-11-25, P2-12: "My city is missing" tells the admins.
    reportMissing: signedIn
      .route({ method: 'POST', path: '/places/report-missing', summary: 'Tell the admins a city or town is missing from the list (its name and country; at most five a day); audited' })
      .input(reportMissingPlaceInput)
      .handler(({ context, input }) => reportMissingPlace(context.principal, input, context.meta)),
  },
  dashboard: {
    overview: base
      .route({ method: 'GET', path: '/dashboard', summary: "The signed-in account's dashboard: teachers, requests, schools, allowance, notifications" })
      .handler(({ context }) => dashboardOverview(context.principal)),
    // The dashboard's grouped menu (docs/adr/0039-member-navigation.md): own data and counts only.
    nav: base
      .route({ method: 'GET', path: '/dashboard/nav', summary: "The signed-in account's dashboard menu: account type, profile, administered organizations, unread and waiting counts" })
      .handler(({ context }) => dashboardNav(context.principal)),
    // Journey review P2-5 (docs/adr/0082-organization-overview.md).
    organizations: base
      .route({
        method: 'GET',
        path: '/dashboard/organizations',
        summary: 'The organizations the signed-in account administers at a glance: members, linked and waiting schools, the next event, the plan and what is left to do',
      })
      .handler(({ context }) => organizationOverview(context.principal)),
  },
  // M12: /admin/system (plan §3.1 "Наблюдение"): counts, queue names and times only.
  system: {
    status: staffWithSecondFactor
      .route({
        method: 'GET',
        path: '/admin/system',
        summary: 'Job queue depth, failed jobs, failed e-mail deliveries and the time of the last local backup (staff with a verified second factor)',
      })
      .handler(({ context }) => systemStatus(context.principal)),
  },
};

export type Router = typeof router;
/** The router as a client sees it: the type src/lib/rpc-client gives the browser's client (M05). */
export type AppRouterClient = RouterClient<Router>;
