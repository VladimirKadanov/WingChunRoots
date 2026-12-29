// Server Action ↔ API mapping (plan §6.8; milestone M02, In scope 3). Every Server Action of the
// app is a thin wrapper over either oRPC procedures (the account data: /api/rpc and /api/v1) or
// Better Auth endpoints (signing up and in, e-mail confirmation, password reset, two-factor
// authentication: /api/auth, cookie or bearer), or both (sign-in, then account.landing for where
// to go next). A native client therefore reaches everything a web form does. api-parity.test.ts
// checks this table against the code: every exported Server Action is listed, every target exists
// and is served, and the action itself (or a helper of its file that it calls) calls it.

/** The procedures (`rpc`) and Better Auth endpoints (`auth`) an action wraps; at least one. */
export type ActionTarget = { rpc?: readonly string[]; auth?: readonly string[] };

/** `<file>#<exported function>` → what it wraps. */
export const SERVER_ACTION_TARGETS: Readonly<Record<string, ActionTarget>> = {
  'src/app/sign-up/actions.ts#signUpAction': { auth: ['/sign-up/email'] },
  'src/app/sign-in/actions.ts#signInAction': { auth: ['/sign-in/email'], rpc: ['account.landing'] },
  'src/app/sign-in/actions.ts#verifySecondFactorAction': {
    auth: ['/two-factor/verify-totp', '/two-factor/verify-backup-code'],
    rpc: ['account.landing'],
  },
  'src/app/verify-email/actions.ts#confirmEmailAction': { auth: ['/verify-email'] },
  'src/app/verify-email/actions.ts#resendConfirmationAction': { auth: ['/send-verification-email'] },
  'src/app/reset-password/actions.ts#requestResetAction': { auth: ['/request-password-reset'] },
  'src/app/reset-password/actions.ts#resetPasswordAction': { auth: ['/reset-password'] },
  'src/app/account/actions.ts#signOutAction': { auth: ['/sign-out'] },
  'src/app/account/security/actions.ts#enableTwoFactorAction': { auth: ['/two-factor/enable'] },
  'src/app/account/security/actions.ts#confirmTwoFactorAction': { auth: ['/two-factor/verify-totp', '/two-factor/verify-backup-code'] },
  'src/app/account/security/actions.ts#verifySessionAction': { auth: ['/two-factor/verify-totp', '/two-factor/verify-backup-code'] },
  'src/app/account/security/actions.ts#newBackupCodesAction': { auth: ['/two-factor/generate-backup-codes'] },
  'src/app/account/security/actions.ts#disableTwoFactorAction': { auth: ['/two-factor/disable'] },
  'src/app/account/security/actions.ts#changePasswordAction': { auth: ['/change-password'] },
  'src/app/account/security/actions.ts#changeEmailAction': { auth: ['/change-email'] },
  'src/app/account/security/actions.ts#signOutOtherDevicesAction': { auth: ['/revoke-other-sessions'] },
  'src/app/onboarding/actions.ts#onboardAction': { rpc: ['consent.record', 'account.onboard', 'account.setType'] },
  'src/app/onboarding/actions.ts#confirmConsentsAction': { rpc: ['consent.record'] },
  // M08: plans, test plans and notifications.
  'src/app/dashboard/actions.ts#markReadAction': { rpc: ['notifications.markRead', 'notifications.markAllRead'] },
  'src/app/dashboard/actions.ts#requestPilotAccessAction': { rpc: ['plans.requestPilotAccess'] },
  // Role replay 2026-11-25, P2-12: "My city is missing".
  'src/app/dashboard/places/missing/actions.ts#reportMissingPlaceAction': { rpc: ['places.reportMissing'] },
  // Journey review 2026-11-26, P2-2: "My lineage is not listed".
  'src/app/dashboard/lineages/missing/actions.ts#reportMissingLineageAction': { rpc: ['lineage.reportMissing'] },
  'src/app/account/plan/actions.ts#setAccountTypeAction': { rpc: ['account.setType'] },
  // Tester feedback 2026-12-04 (ADR 0091): "Switch to a Sifu account" beside a plan of the other type.
  'src/app/account/plan/actions.ts#switchTypeForPlanAction': { rpc: ['account.setType'] },
  // M18: notice e-mail preferences and the one-press unsubscribe.
  'src/app/account/notifications/actions.ts#setNotificationEmailsAction': { rpc: ['notifications.preferences', 'notifications.setPreference'] },
  'src/app/unsubscribe/actions.ts#unsubscribeAction': { rpc: ['notifications.unsubscribe'] },
  'src/app/admin/grants/actions.ts#createGrantAction': { rpc: ['grants.create'] },
  'src/app/admin/grants/actions.ts#revokeGrantAction': { rpc: ['grants.revoke'] },
  'src/app/admin/grants/actions.ts#closeRequestAction': { rpc: ['grants.closeRequest'] },
  // M07: the profile editor, consents and account deletion.
  'src/app/dashboard/profile/actions.ts#saveProfileAction': { rpc: ['profile.update'] },
  'src/app/dashboard/profile/actions.ts#saveProfileLinksAction': { rpc: ['profile.setLinks'] },
  'src/app/account/privacy/actions.ts#withdrawConsentAction': { rpc: ['consent.withdraw'] },
  'src/app/account/privacy/actions.ts#requestDeletionAction': { rpc: ['account.requestDeletion'] },
  // M09: teacher requests and independent approvals.
  'src/app/dashboard/teachers/actions.ts#requestTeacherAction': { rpc: ['relationships.request'] },
  'src/app/dashboard/teachers/actions.ts#resubmitRequestAction': { rpc: ['relationships.resubmit'] },
  'src/app/dashboard/teachers/actions.ts#withdrawRequestAction': { rpc: ['relationships.withdraw'] },
  'src/app/dashboard/teachers/actions.ts#remindTeacherAction': { rpc: ['relationships.remind'] },
  'src/app/dashboard/teachers/actions.ts#showProfilePubliclyAction': { rpc: ['profile.publish'] },
  'src/app/dashboard/teachers/actions.ts#endTrainingAction': { rpc: ['relationships.end'] },
  'src/app/dashboard/students/requests/actions.ts#approveRequestAction': { rpc: ['relationships.approve'] },
  'src/app/dashboard/students/requests/actions.ts#rejectRequestAction': { rpc: ['relationships.reject'] },
  'src/app/dashboard/students/requests/actions.ts#startAnsweringAsSifuAction': { rpc: ['account.setType'] },
  // M10a: historical teachers, evidence and the review queue.
  'src/app/dashboard/teachers/historical/actions.ts#requestHistoricalAction': { rpc: ['relationships.requestHistorical'] },
  'src/app/dashboard/teachers/historical/actions.ts#discardEvidenceAction': { rpc: ['evidence.discard'] },
  'src/app/admin/review/actions.ts#assignCaseAction': { rpc: ['review.assign'] },
  'src/app/admin/review/actions.ts#decideCaseAction': { rpc: ['review.decide'] },
  'src/app/admin/review/actions.ts#addNoteAction': { rpc: ['review.note'] },
  'src/app/admin/review/actions.ts#askTeacherAction': { rpc: ['review.askTeacher'] },
  'src/app/admin/review/actions.ts#archiveUpdateAction': { rpc: ['archive.update'] },
  // ADR 0089: impersonation reports (the first check, a code seen on a page).
  'src/app/admin/review/actions.ts#triageIdentityAction': { rpc: ['identity.triage'] },
  'src/app/admin/review/actions.ts#checkIdentityCodeAction': { rpc: ['identity.checkCode'] },
  // M26: the archive editor (docs/adr/0034-archive-editor.md).
  'src/app/admin/archive/actions.ts#createLineageAction': { rpc: ['archiveEditor.createLineage'] },
  'src/app/admin/archive/actions.ts#updateLineageAction': { rpc: ['archiveEditor.updateLineage'] },
  'src/app/admin/archive/actions.ts#createRecordAction': { rpc: ['archiveEditor.createRecord'] },
  // Owner feedback 2026-12-11 (ADR 0092): the record page's archive forms.
  'src/app/admin/archive/record-actions.ts#publishRecordAction': { rpc: ['archiveEditor.publishRecord'] },
  'src/app/admin/archive/record-actions.ts#addRecordPhotoAction': { rpc: ['archiveEditor.addPhoto'] },
  'src/app/admin/archive/record-actions.ts#setRecordProfilePhotoAction': { rpc: ['archiveEditor.setProfilePhoto'] },
  'src/app/admin/archive/record-actions.ts#removeRecordPhotoAction': { rpc: ['gallery.remove'] },
  'src/app/admin/archive/record-actions.ts#saveRecordVideosAction': { rpc: ['archiveEditor.setVideos'] },
  'src/app/admin/archive/record-actions.ts#endRecordPartAction': { rpc: ['archiveEditor.endPart'] },
  'src/app/admin/archive/record-actions.ts#saveRecordRanksAction': { rpc: ['archiveEditor.setRanks'] },
  'src/app/admin/archive/record-actions.ts#saveRecordTeacherUnknownAction': { rpc: ['archiveEditor.setTeacherUnknown'] },
  'src/app/admin/archive/actions.ts#addLinkAction': { rpc: ['archiveEditor.addLink'] },
  'src/app/admin/archive/actions.ts#endLinkAction': { rpc: ['archiveEditor.endLink'] },
  'src/app/admin/archive/actions.ts#editLinkAction': { rpc: ['archiveEditor.editLink'] },
  'src/app/admin/archive/actions.ts#mergeRecordAction': { rpc: ['archiveEditor.mergeRecord'] },
  // Review 2026-11: a staff take-down of a profile and its restore.
  'src/app/admin/review/actions.ts#takeDownAction': { rpc: ['moderation.takeDown'] },
  'src/app/admin/review/actions.ts#restoreAction': { rpc: ['moderation.restore'] },
  'src/app/admin/accounts/actions.ts#suspendAction': { rpc: ['accounts.suspend'] },
  'src/app/admin/accounts/actions.ts#unsuspendAction': { rpc: ['accounts.unsuspend'] },
  'src/app/admin/accounts/actions.ts#eraseAction': { rpc: ['accounts.erase'] },
  // M11: schools and their listing.
  'src/app/dashboard/schools/actions.ts#createSchoolAction': { rpc: ['schools.create'] },
  'src/app/dashboard/schools/actions.ts#updateSchoolAction': { rpc: ['schools.update'] },
  'src/app/dashboard/schools/actions.ts#submitSchoolAction': { rpc: ['schools.submit'] },
  'src/app/dashboard/schools/actions.ts#confirmSchoolAction': { rpc: ['schools.confirm'] },
  // M10b: invitations, profile claims, instructor verification, reports and arbitration.
  'src/app/admin/review/actions.ts#arbitrateAction': { rpc: ['review.arbitrate'] },
  'src/app/dashboard/teachers/invite/actions.ts#inviteTeacherAction': { rpc: ['relationships.invite'] },
  'src/app/dashboard/teachers/invite/actions.ts#sendInvitationAction': { rpc: ['invitations.send'] },
  'src/app/invite/[token]/actions.ts#acceptInvitationAction': { rpc: ['invitations.accept'] },
  'src/app/claim/[token]/actions.ts#acceptClaimLinkAction': { rpc: ['claimLinks.accept'] },
  // ADR 0040: "Ask to claim this profile" on a public record.
  'src/app/people/[slug]/claim/actions.ts#requestClaimAction': { rpc: ['claims.request'] },
  'src/app/dashboard/instructor/actions.ts#requestInstructorAction': { rpc: ['instructor.request'] },
  'src/app/dashboard/cases/[id]/actions.ts#replyCaseAction': { rpc: ['cases.reply'] },
  'src/app/dashboard/confirmations/[id]/actions.ts#answerConfirmationAction': { rpc: ['claimConfirmations.answer'] },
  'src/app/people/[slug]/report/actions.ts#reportProfileAction': { rpc: ['reports.create'] },
  // M14: a moderator's removal of a reported profile photo.
  'src/app/admin/review/actions.ts#removePhotoAction': { rpc: ['photos.remove'] },
  // M16: a moderator's removal of a gallery photo of a reported profile, or of a school's photo.
  'src/app/admin/review/actions.ts#removeGalleryPhotoAction': { rpc: ['gallery.remove'] },
  'src/app/admin/review/actions.ts#removeSchoolPhotoAction': { rpc: ['schoolPhotos.remove'] },
  // M15: organizations, their school links and their plan.
  'src/app/dashboard/organization/actions.ts#applyOrganizationAction': { rpc: ['organizations.apply'] },
  'src/app/dashboard/organization/actions.ts#updateOrganizationAction': { rpc: ['organizations.update'] },
  'src/app/dashboard/organization/actions.ts#addOrganizationAdminAction': { rpc: ['organizations.addAdmin'] },
  'src/app/dashboard/organization/actions.ts#removeOrganizationAdminAction': { rpc: ['organizations.removeAdmin'] },
  'src/app/dashboard/organization/actions.ts#addOrganizationMemberAction': { rpc: ['organizations.addMember'] },
  'src/app/dashboard/organization/actions.ts#endOrganizationMemberAction': { rpc: ['organizations.endMember'] },
  'src/app/dashboard/organization/actions.ts#withdrawOrganizationRequestAction': { rpc: ['organizations.withdrawRequest'] },
  // Review 2026-11-13 (ADR 0088): the answers to naming requests.
  'src/app/dashboard/naming/actions.ts#answerNamingAction': { rpc: ['naming.answer'] },
  'src/app/admin/archive/naming/actions.ts#reviewNamingAction': { rpc: ['naming.review'] },
  'src/app/dashboard/organization/actions.ts#requestOrganizationSchoolAction': { rpc: ['organizations.requestSchool'] },
  'src/app/dashboard/organization/actions.ts#endOrganizationSchoolAction': { rpc: ['organizations.endSchoolLink'] },
  'src/app/dashboard/schools/actions.ts#answerOrganizationLinkAction': { rpc: ['organizations.answerSchoolLink'] },
  'src/app/dashboard/schools/actions.ts#answerInstructorAction': { rpc: ['schools.answerInstructor'] },
  'src/app/dashboard/schools/actions.ts#setCoManagerAction': { rpc: ['schools.setCoManager'] },
  'src/app/dashboard/schools/actions.ts#endOrganizationLinkAction': { rpc: ['organizations.endSchoolLink'] },
  // M21: trial lesson requests and the schedule and fees.
  'src/app/schools/[slug]/trial/actions.ts#requestTrialAction': { rpc: ['trial.request'] },
  'src/app/dashboard/schools/actions.ts#decideTrialAction': { rpc: ['trial.answer', 'trial.decline', 'trial.close'] },
  // Review 2026-11: the sender's "Withdraw request".
  'src/app/dashboard/trial-lessons/actions.ts#withdrawTrialAction': { rpc: ['trial.withdraw'] },
  'src/app/dashboard/schools/actions.ts#updateScheduleAction': { rpc: ['schools.updateSchedule'] },
  // M22: paid plans in test mode (the provider's events arrive at POST /api/billing/webhook).
  'src/app/account/plan/_billing/actions.ts#startCheckoutAction': { rpc: ['billing.checkout'] },
  'src/app/account/plan/_billing/actions.ts#cancelSubscriptionAction': { rpc: ['billing.cancel'] },
  'src/app/account/plan/_billing/actions.ts#resumeSubscriptionAction': { rpc: ['billing.resume'] },
  // ADR 0106: another card, and the receipt of a payment.
  'src/app/account/plan/_billing/actions.ts#replaceCardAction': { rpc: ['billing.replaceCard'] },
  'src/app/account/plan/_billing/actions.ts#openReceiptAction': { rpc: ['billing.receipt'] },
  'src/app/billing/test-checkout/[id]/actions.ts#testPayAction': { rpc: ['billing.testPay'] },
  'src/app/admin/billing/[id]/actions.ts#moveTestClockAction': { rpc: ['billing.testClock'] },
  // M23: a change of plan or billing period (also on an organization's billing page), and Federation trials.
  'src/app/account/plan/_billing/actions.ts#changePlanAction': { rpc: ['billing.changePlan'] },
  'src/app/account/plan/_billing/actions.ts#cancelChangeAction': { rpc: ['billing.cancelChange'] },
  'src/app/admin/organizations/actions.ts#startTrialAction': { rpc: ['federationTrials.start'] },
  'src/app/admin/organizations/actions.ts#endTrialAction': { rpc: ['federationTrials.end'] },
  'src/app/admin/organizations/actions.ts#grantOrganizationPlanAction': { rpc: ['organizations.grant'] },
  'src/app/admin/organizations/actions.ts#revokeOrganizationPlanAction': { rpc: ['organizations.revokeGrant'] },
  // M24: organization tools (the import, teacher claims and leaving a membership).
  'src/app/dashboard/organization/tools-actions.ts#previewImportAction': { rpc: ['organizationTools.importPreview'] },
  'src/app/dashboard/organization/tools-actions.ts#commitImportAction': { rpc: ['organizationTools.importCommit'] },
  'src/app/dashboard/organization/tools-actions.ts#discardImportAction': { rpc: ['organizationTools.importDiscard'] },
  'src/app/dashboard/organization/tools-actions.ts#makeClaimLinksAction': { rpc: ['organizationTools.makeClaimLinks'] },
  'src/app/dashboard/organization/tools-actions.ts#replaceClaimLinkAction': { rpc: ['organizationTools.replaceClaimLink'] },
  'src/app/dashboard/organization/tools-actions.ts#withdrawClaimAction': { rpc: ['organizationTools.withdrawClaim'] },
  'src/app/dashboard/organization/tools-actions.ts#leaveOrganizationAction': { rpc: ['organizationTools.leave'] },
  // M17: events (the poster is uploaded and removed from the browser through /api/rpc).
  'src/app/dashboard/events/actions.ts#createEventAction': { rpc: ['events.create'] },
  'src/app/dashboard/events/actions.ts#updateEventAction': { rpc: ['events.update'] },
  'src/app/dashboard/events/actions.ts#cancelEventAction': { rpc: ['events.cancel'] },
  'src/app/events/[slug]/actions.ts#removeEventAction': { rpc: ['events.remove'] },
  // M19: the training passport (certificates are uploaded and removed from the browser through /api/rpc).
  'src/app/dashboard/passport/actions.ts#setVisibilityAction': { rpc: ['passport.setVisibility'] },
  'src/app/dashboard/passport/actions.ts#proposeCorrectionAction': { rpc: ['passport.updateEntry'] },
  // ADR 0046: attendance requests, from the student and to the organizer.
  'src/app/dashboard/passport/actions.ts#claimAttendanceAction': { rpc: ['passport.claimAttendance'] },
  'src/app/dashboard/passport/actions.ts#withdrawClaimAction': { rpc: ['passport.withdrawEntry'] },
  'src/app/dashboard/passport/actions.ts#setRankPhotosAction': { rpc: ['passport.setRankPhotos'] },
  'src/app/dashboard/events/attendance/actions.ts#decideAttendanceAction': { rpc: ['passport.decideAttendance'] },
  'src/app/dashboard/students/actions.ts#addRankAction': { rpc: ['passport.addRank'] },
  'src/app/dashboard/students/actions.ts#addExamAction': { rpc: ['passport.addExam'] },
  'src/app/dashboard/students/actions.ts#addSkillAction': { rpc: ['passport.addSkill'] },
  'src/app/dashboard/students/actions.ts#updateEntryAction': { rpc: ['passport.updateEntry'] },
  'src/app/dashboard/students/actions.ts#withdrawEntryAction': { rpc: ['passport.withdrawEntry'] },
  'src/app/dashboard/students/actions.ts#markAttendanceAction': { rpc: ['passport.markAttendance'] },
  // ADR 0072: a grading for several students, and the account's rank ladder.
  'src/app/dashboard/students/grading/actions.ts#recordGradingAction': { rpc: ['passport.recordGrading'] },
  'src/app/dashboard/students/ladder/actions.ts#setLadderAction': { rpc: ['passport.setLadder'] },
  'src/app/people/[slug]/passport-actions.ts#removePassportEntryAction': { rpc: ['passport.remove'] },
  'src/app/dashboard/profile/actions.ts#saveSupporterAction': { rpc: ['profile.setSupporter'] },
  'src/app/dashboard/profile/actions.ts#saveHomePicksAction': { rpc: ['profile.setHomePicks'] },
  'src/app/dashboard/profile/actions.ts#saveProfileVideosAction': { rpc: ['profile.setVideos'] },
  'src/app/people/[slug]/video-actions.ts#removeProfileVideoAction': { rpc: ['profile.removeVideo'] },
  'src/app/people/[slug]/link-actions.ts#removeProfileLinkAction': { rpc: ['profile.removeLink'] },
  // ADR 0100: books and articles, on a member's own profile, on an archive record and (staff) off the public pages.
  'src/app/dashboard/profile/actions.ts#addProfileWorkAction': { rpc: ['bibliography.add', 'bibliography.setCover'] },
  'src/app/dashboard/profile/actions.ts#saveProfileWorkAction': { rpc: ['bibliography.update', 'bibliography.removeCover', 'bibliography.setCover', 'bibliography.tie'] },
  'src/app/dashboard/profile/actions.ts#tieProfileWorkAction': { rpc: ['bibliography.tie'] },
  'src/app/dashboard/profile/actions.ts#untieProfileWorkAction': { rpc: ['bibliography.untie'] },
  'src/app/admin/archive/record-actions.ts#addRecordWorkAction': { rpc: ['bibliography.add', 'bibliography.setCover'] },
  'src/app/admin/archive/record-actions.ts#saveRecordWorkAction': { rpc: ['bibliography.update', 'bibliography.removeCover', 'bibliography.setCover', 'bibliography.tie'] },
  'src/app/admin/archive/record-actions.ts#tieRecordWorkAction': { rpc: ['bibliography.tie'] },
  'src/app/admin/archive/record-actions.ts#untieRecordWorkAction': { rpc: ['bibliography.untie'] },
  // ADR 0104: the archive's own works of the Library, a matched author, and the details of a photo.
  'src/app/admin/archive/record-actions.ts#linkRecordWorkAuthorAction': { rpc: ['bibliography.tie'] },
  'src/app/admin/archive/works/actions.ts#addLibraryWorkAction': { rpc: ['bibliography.add', 'bibliography.setCover'] },
  'src/app/admin/archive/works/actions.ts#saveLibraryWorkAction': { rpc: ['bibliography.update', 'bibliography.removeCover', 'bibliography.setCover'] },
  'src/app/admin/archive/works/actions.ts#tieLibraryWorkAction': { rpc: ['bibliography.tie'] },
  'src/app/admin/archive/works/actions.ts#untieLibraryWorkAction': { rpc: ['bibliography.untie'] },
  'src/app/admin/archive/works/actions.ts#removeLibraryWorkAction': { rpc: ['bibliography.remove'] },
  'src/app/admin/archive/photos/actions.ts#savePhotoDetailsAction': { rpc: ['archiveEditor.updatePhoto'] },
  'src/app/admin/archive/photos/actions.ts#namePhotoPersonAction': { rpc: ['archiveEditor.namePhotoPerson'] },
  'src/app/admin/archive/photos/actions.ts#unnamePhotoPersonAction': { rpc: ['archiveEditor.unnamePhotoPerson'] },
  'src/app/people/[slug]/bibliography-actions.ts#removeProfileWorkAction': { rpc: ['bibliography.remove', 'bibliography.removeCover'] },
  // ADR 0048: private follows from the kung fu family page.
  'src/app/dashboard/family/actions.ts#followAction': { rpc: ['follows.add'] },
  'src/app/dashboard/family/actions.ts#unfollowAction': { rpc: ['follows.remove'] },
  // M25: succession, lineage dispute reports, appeals and archival record proposals.
  'src/app/dashboard/succession/actions.ts#nominateSuccessorAction': { rpc: ['succession.nominate'] },
  'src/app/dashboard/succession/actions.ts#answerNominationAction': { rpc: ['succession.answer'] },
  'src/app/dashboard/succession/actions.ts#revokeNominationAction': { rpc: ['succession.revoke'] },
  'src/app/dashboard/succession/actions.ts#requestSuccessionAction': { rpc: ['succession.request'] },
  'src/app/people/[slug]/dispute/actions.ts#reportLineageAction': { rpc: ['disputes.report'] },
  'src/app/dashboard/cases/[id]/actions.ts#appealDecisionAction': { rpc: ['appeals.create'] },
  // ADR 0089: impersonation reports (filing, a side's proof, a voucher's answer).
  'src/app/people/[slug]/identity/actions.ts#reportIdentityAction': { rpc: ['identity.report'] },
  'src/app/dashboard/cases/[id]/actions.ts#askVouchAction': { rpc: ['identity.askVouch'] },
  'src/app/dashboard/cases/[id]/actions.ts#addCodeAction': { rpc: ['identity.addCode'] },
  'src/app/dashboard/cases/[id]/actions.ts#confirmCodeAction': { rpc: ['identity.confirmCode'] },
  'src/app/dashboard/vouches/[id]/actions.ts#answerVouchAction': { rpc: ['identityVouches.answer'] },
  'src/app/people/[slug]/record/actions.ts#proposeRecordAction': { rpc: ['records.propose'] },
};
