export const modules = ['career', 'family', 'health', 'inspiration'] as const
export type ModuleCode = (typeof modules)[number]
export interface ClockProvider {
  now(): number
}
export interface WeekIdentity {
  monthWeekNo: number
  monthWeekIndex: number
  weekLabel: string
}
export interface Week extends WeekIdentity {
  normalDeadlineAt: number | null
  weekGoalLockAt: number
  termId: number
  moduleCode: string
  weekStart: string
  weekNo: number
  yearMonth: string
  openAt: number
  remindAt: number
  deadlineAt: number
  weekLockAt: number
  sealedAt: number | null
  revision: number
  dates: string[]
  dailyCutoffTime: string
  dailyWarnLeadMinutes: number
  requireDailyEachDay: boolean
  extended?: boolean
  hasPlan: boolean
  isAssessed: boolean
}
export interface Task {
  id: number
  taskDate: string
  content: string
  weekGoalId: number | null
  isCompleted: boolean
  completedAt: number | null
  sortOrder: number
}
export interface Submission {
  id?: number
  revision: number
  status: string
  submittedAt: number | null
  deadlineAt: number
  structureLockAt: number | null
  unlockKind: string
  unlockExpiresAt: number | null
  unlockReason?: string | null
  isLate: boolean
  requiredDates: string[]
  isExempt: boolean
}
export interface Actor {
  isReadOnly?: boolean
  id: number
  displayName: string
  title: string
  avatarBg: string
  isAdmin: boolean
  isStudent: boolean
  isCoach?: boolean
  enabledDirectorModules?: string[]
  directorModules: string[]
}
export type MemberDTO = Pick<Actor, 'id' | 'displayName' | 'title' | 'avatarBg'>
export interface TermDTO {
  id: number
  name: string
  startDate: string
  endDate: string
  isConfirmed: boolean
  isCurrent: boolean
  isArchived: boolean
  activatedAt: number | null
  switchedAt: number | null
}
export interface ActionLink {
  noActionNeeded: boolean
  effectiveTaskCount: number
  doneTaskCount: number
  needsActionPlan: boolean
  canArrangeAction: boolean
  actionLinkState: 'LINKED' | 'NEEDS_ACTION_PLAN' | 'NO_ACTION_NEEDED' | 'INACTIVE'
  actionLinkLabel: string
}
export interface GoalDTO extends Partial<ActionLink>, Partial<GoalCriteria>, Partial<OutcomePair> {
  outcomeStatus?: OutcomeDTO['outcomeStatus']
  actualOutcome?: string
  nextStepNote?: string
  shareRevision?: number
  id: number
  content: string
  sortOrder: number
}
export interface PeriodDTO {
  totalWeeks: number
  activeWeeks: number
  progress: number | null
  activeAvg: number | null
}
export interface MonthDTO extends PeriodDTO {
  yearMonth: string
  weeks: number[]
  isSealed: boolean
  isFuture: boolean
  canEdit: boolean
}
export interface UpperGoalsDTO {
  termGoals: GoalDTO[]
  monthGoals: GoalDTO[]
  termGoalsVersion: string
  monthGoalsVersion: string
}
export interface DailyDTO {
  taskDate: string
  done: number
  total: number
  exempt: boolean
  overdue: boolean
  status: 'EXEMPT' | 'MISSING' | 'NO_TASKS' | 'OVERDUE' | 'DONE' | 'PENDING'
}
export interface LightDTO {
  light: string | null
  label: string
  reasons: string[]
}
export interface ProgressDTO {
  weekProgress: number | null
  monthProgress: number | null
  termProgress: number | null
  weekDoneCount: number
  weekTotalCount: number
}
export type FollowupStatus = 'COMMENT' | 'FOLLOWING' | 'RESOLVED'
export interface ReviewSummaryDTO {
  hasReflection: boolean
  followupCount: number
  latestFollowupStatus: FollowupStatus | null
}
export interface DueDTO {
  dueDone: number
  dueTotal: number
  dueProgress: number | null
}
export interface ReflectionDTO {
  discoveries: string
  id: number
  summary: string
  blockers: string
  nextAdjustments: string
  revision: number
  createdAt: number
  updatedAt: number
}
export interface FollowupDTO {
  observation: string
  appreciation: string
  question: string
  suggestedNextStep: string
  nextCheckinDate: string | null
  id: number
  authorId: number
  authorName: string
  authorRole: 'DIRECTOR' | 'COACH'
  followupStatus: FollowupStatus
  content: string
  revision: number
  createdAt: number
  updatedAt: number
  canEdit: boolean
}
export interface ReviewDTO {
  reflection: ReflectionDTO | null
  followups: FollowupDTO[]
}
export interface TodayTaskDTO extends Task {
  weekGoalTitle: string | null
  canCheck: boolean
  lockReason: string | null
}
export interface TodayModuleDTO extends DueDTO {
  graceDailyCutoffAt: number | null
  confirmExemption: boolean
  weekCommitments: GoalDTO[]
  moduleCode: string
  moduleName: string
  weekStart: string
  weekEnd: string
  monthWeekNo: number
  weekLabel: string
  submitted: boolean
  isSealed: boolean
  revision: number
  weekProgress: number | null
  todayStats: {
    doneCount: number
    totalCount: number
    isRequired: boolean
    status: DailyDTO['status']
  }
  todayTasks: TodayTaskDTO[]
  overdueTasks: TodayTaskDTO[]
  nextDeadline: {
    type: 'SUBMIT' | 'MAKEUP' | 'ONBOARDING' | 'DAILY' | 'WEEK_LOCK'
    at: number
    remainingMs: number
    missingLevels: Level[]
    missingDates: string[]
  } | null
  reflectionSummary: ReviewSummaryDTO
}
export interface TodayDTO extends CultureContext {
  recentMoments?: MomentDTO[]
  features?: ClassFeatures
  supportSummary?: {
    pendingIncoming: number
    pendingOutgoing: number
    latestPartnerResponse: ResponseKind | null
  }
  growthVision: GrowthVisionDTO | null
  commitments: (GoalDTO & { moduleCode: string })[]
  today: string
  term: TermDTO | null
  modules: TodayModuleDTO[]
}
// sourceKey is scoped to a single preview. Numeric IDs below are local source ordinals.
export interface CopyTaskDTO {
  sourceKey: string
  sourceGoalKey: string | null
  id: number
  content: string
  weekGoalId: number | null
  weekday: number
  taskDate: string
}
export interface CopyApplyRequest {
  termId?: number
  sourceWeekStart?: string
  revision: number
  previewVersion: string
  goalIds?: (string | number)[]
  taskIds?: (string | number)[]
  skipDuplicates?: boolean
}
export interface CopyPreviewDTO {
  previewVersion: string
  sourceWeekStart: string
  weekStart: string
  revision: number
  goalOverflow: number
  goalsToAdd: { noActionNeeded: boolean; sourceKey: string; id: number; content: string }[]
  tasksToAdd: (CopyTaskDTO & { duplicate: boolean })[]
  skippedTasks: (CopyTaskDTO & { reason: 'EXEMPT' | 'NON_EXECUTION_DAY' })[]
}
export type FollowupReason =
  | 'OVERDUE_UNSUBMITTED'
  | 'MAKEUP_EXPIRING'
  | 'CONSECUTIVE_OVERDUE'
  | 'PAST_TASK_OVERDUE'
  | 'TODAY_CUTOFF_SOON'
export interface QueueCardDTO {
  userId: number
  displayName: string
  weekStart: string
  taskDate: string | null
  reasons: FollowupReason[]
  primaryReason: FollowupReason
  suggestedAction: string
  overdueMs: number | null
  remainingMs: number | null
  remainingMinutes: number | null
  consecutiveDays: number
  overdueCount: number
  followupStatus: FollowupStatus | null
  followupCount: number
}
export interface AdminHealthDTO {
  dbStatus: 'ok'
  latestVerifiedBackupAt: number | null
  pendingSealWeeksCount: number
  failedNotificationsCount: number
  reviewNotificationsCount: number
  missingDirectorModules: { moduleCode: string; moduleName: string }[]
}
export interface CellDTO extends LightDTO, WeekIdentity, DueDTO, ReviewSummaryDTO {
  snapshotId?: number
  revisionNo?: number
  weekStart: string
  weekNo: number
  yearMonth: string
  participating: boolean
  isSealed: boolean
  isFuture: boolean
  submitted: boolean
  weekProgress: number | null
  done: number
  total: number
  reasonCode: string | null
  progress: ProgressDTO
}
export interface WorkbenchWeekDTO extends CellDTO, Partial<UpperGoalsDTO> {
  weekEnd: string
  isCurrent: boolean
  rule: Week
  revision: number
  daily: DailyDTO[]
  trafficLight: LightDTO
  termGoals: GoalDTO[]
  monthGoals: GoalDTO[]
  weekGoals: GoalDTO[]
  dailyTasks: (Task & { canCheck: boolean; lockReason: string | null })[]
  submission: Omit<Submission, 'unlockReason'> & {
    unlockReason?: string
    submissionFinalStatus: string | null
  }
  locks: LayerLocks
  permissions: {
    blockedLevels: Level[]
    canRevise: boolean
    canSubmitForUser: boolean
    canEditUpperGoals: boolean
    canEditWeekStructure: boolean
    canSubmitWeek: boolean
    canCheckDaily: boolean
    canUnlock: boolean
    lockReason: string | null
  }
  participation: {
    participating: boolean
    requiredDates: string[]
    editableDates: string[]
    exemptReason: string | null
    monthWeekCount: number
    termWeekCount: number
    calendarWeekNumber: number
  }
  deadlines: {
    remindAt: number
    deadlineAt: number
    todayCutoffAt: number
    todayWarnAt: number
    weekLockAt: number
  }
}
export interface WorkbenchPanoramaDTO {
  directors: { id: number; displayName: string }[]
  missingDirector: boolean
  targetUser: MemberDTO & {
    joinNote: string
    joinedAt: number | null
    joinWeekNo: number | null
    unlockKind: string
    exemptDates: string[]
  }
  term: TermDTO
  termStat: PeriodDTO
  termGoals: GoalDTO[]
  termGoalsVersion: string
  monthGoals: Record<string, GoalDTO[]>
  months: (MonthDTO & UpperGoalsDTO)[]
  weeks: WorkbenchWeekDTO[]
  switcher?: (MemberDTO &
    ReviewSummaryDTO & {
      monthProgress: number | null
      light: string | null
      label?: string
      weekProgress?: number | null
    })[]
}
export interface WeeklyChartDTO extends WeekIdentity {
  weekNo: number
  weekStart: string
  yearMonth: string
  avgWeekProgress: number | null
  onTimeRate: number | null
  onTime: number
  due: number
  isFuture: boolean
}
export interface MonthlyChartDTO {
  yearMonth: string
  progress: number | null
  activeAvg: number | null
  weeks: WeeklyChartDTO[]
}
export interface ReportKpiDTO extends WeeklyChartDTO {
  totalActiveStudents: number
  avgTermProgress: number | null
  monthly: MonthlyChartDTO[]
  participatingCount: number
  nonParticipatingCount: number
  submittedCount: number
  lateMakeup: number
  onboardingGrace: number
  lights: Record<string, number>
  reasonBreakdown: Record<string, number>
}
export interface ReportWeekDTO extends CellDTO, Omit<Submission, 'requiredDates' | 'unlockReason'> {
  monthWeekCount: number
  termWeekCount: number
  submissionFinalStatus: string | null
  canViewDetail: boolean
  canUnlock: boolean
  daily?: DailyDTO[]
}
export interface ReportPanoramaDTO {
  scope: 'active' | 'history'
  asOfDate: string
  followupsQueue?: QueueCardDTO[]
  execution: ExecutionDTO
  notice: string
  term: TermDTO
  focusWeek: Week
  weekRules: Week[]
  kpi: ReportKpiDTO
  rows: {
    user: MemberDTO & {
      isDirector: boolean
      memberStatus: string | null
      accountStatus: string
      isStudent: boolean
    }
    canViewDetail: boolean
    termStat: PeriodDTO
    termWeekCount: number
    termProgress: number | null
    months: MonthDTO[]
    weeks: ReportWeekDTO[]
    focusWeek: ReportWeekDTO
  }[]
  charts: { monthly: MonthlyChartDTO[]; weekly: WeeklyChartDTO[] }
}
export interface NotificationLogDTO {
  termName: string | null
  invalidationReason: string | null
  id: number
  termId: number | null
  moduleCode: string
  channel: string
  messageKind: 'MARKDOWN' | 'MENTION'
  partNo: number
  partTotal: number
  status: string
  notifyType: string
  batch: string
  detail: string
  attempts: number[]
  retryCount: number
  errorMsg: string | null
  invalidatedAt: number | null
  reviewConclusion: 'DELIVERED' | 'NOT_DELIVERED' | null
  createdAt: number
  updatedAt: number
  expiresAt: number | null
  nextTryAt: number | null
}
export interface AuditLogDTO {
  termId: number | null
  termName: string | null
  termScope: 'TERM' | 'GLOBAL_OR_UNKNOWN'
  id: number
  operatorId: number | null
  actor: string | null
  action: string
  targetType: string
  targetId: string
  createdAt: number
  detail: string
}
export interface BackupDTO {
  filename: string
  type: 'MANUAL' | 'SCHEDULED' | 'UNKNOWN'
  createdAt: number
  size: number
  verified: boolean
  verifiedAt: number | null
}
export type Level = 'L1' | 'L2' | 'L3' | 'L4'
export interface LayerLock {
  source: string
  automaticAt: number
  expiresAt: number | null
  nextChangeAt: number | null
  locked: boolean
  canEdit: boolean
  canCorrect: boolean
  scope: 'ALL' | 'USER' | null
}
export type LayerLocks = Record<Level, LayerLock>
export interface RosterDTO {
  students: (MemberDTO & { sortOrder: number })[]
  rosterVersion: string
}
export interface ExecutionDTO extends WeekIdentity {
  weekEnd: string
  weekNo: number
  weekStart: string
  normalDeadlineAt: number | null
  extendedDeadlineAt: number | null
  weekLockAt: number
  directors: { id: number; displayName: string }[]
  missingDirector: boolean
  groups: Record<'submitted' | 'overdue' | 'onboarding' | 'makeup' | 'pending' | 'excluded', number[]>
  counts: Record<string, number>
}
export interface GrantLogDTO {
  createdAt: number
  operatorId: number | null
  action: string
  level?: Level
  userId: number | null
  scope: 'ALL' | 'USER'
  expiresAt: number | null
  reason: string
}
export interface LockRequest {
  termId: number
  targetScope: 'ALL' | 'USER'
  targetUserId?: number
  levels: Level[]
  weekStart?: string
  yearMonth?: string
  action: 'LOCKED' | 'UNLOCKED' | 'DEFAULT'
  durationHours?: 12 | 24 | null
  reason: string
  previewVersion?: string
}
export interface SnapshotRevisionRequest extends OutcomeConfirmation {
  snapshotId: number
  prevRevisionNo: number
  reason: string
  previewVersion?: string
  confirmedTaskIds?: number[]
  termGoals?: GoalInput[]
  monthGoals?: GoalInput[]
  weekGoals?: GoalInput[]
  dailyTasks?: TaskInput[]
}
export type GoalInput = Partial<GoalCriteria> & {
  noActionNeeded?: boolean
  shareRevision?: number
  id?: number
  clientId?: string
  content: string
}
export type TaskInput = Omit<GoalInput, keyof GoalCriteria | 'shareRevision' | 'noActionNeeded'> & {
  taskDate: string
  weekGoalId?: number | null
  weekGoalClientId?: string
}
interface SplitWrite extends OutcomeConfirmation {
  termId?: number
  targetUserId?: number
  reason?: string
}
export interface TermGoalWriteDTO {
  termGoals: GoalDTO[]
  termGoalsVersion: string
}
export interface MonthGoalWriteDTO {
  yearMonth: string
  monthGoals: GoalDTO[]
  monthGoalsVersion: string
}
export interface TermGoalWriteRequest extends SplitWrite {
  termGoalsVersion: string
  termGoals: GoalInput[]
}
export interface MonthGoalWriteRequest extends SplitWrite {
  monthGoalsVersion: string
  monthGoals: GoalInput[]
}
interface SplitWeekWrite extends SplitWrite {
  revision: number
  confirmedTaskIds?: number[]
  confirmationVersion?: string
}
export interface WeekGoalWriteRequest extends SplitWeekWrite {
  weekGoals: GoalInput[]
}
export interface DailyTaskWriteRequest extends SplitWeekWrite {
  dailyTasks: Omit<TaskInput, 'weekGoalClientId'>[]
}
export interface SubmitSavedRequest extends SplitWeekWrite {
  confirmSubmit?: boolean
}
export interface PeriodChangeDTO {
  termId: number
  periodKey: string
  before: number
  after: number
  pinned: boolean
  clearedTransition?: boolean
}
export interface RuleSyncPreviewDTO {
  syncedWeeks: string[]
  periodChanges: PeriodChangeDTO[]
}
export interface GoalWriteRequest extends OutcomeConfirmation {
  termId: number
  targetUserId?: number
  reason?: string
  termGoalsVersion: string
  monthGoalsVersion: string
  termGoals?: GoalInput[]
  monthGoals?: GoalInput[]
}
export interface PlanWriteRequest extends Partial<GoalWriteRequest> {
  termId: number
  revision: number
  weekGoals?: GoalInput[]
  dailyTasks?: TaskInput[]
  confirmedTaskIds?: number[]
  confirmationVersion?: string
  confirmSubmit?: boolean
  saveUpper?: boolean
}
export interface RuleLockFields {
  clearTransitionLocks?: boolean
  syncUnsealedWeeks?: boolean
  termLockWeekNo: number
  termLockDay: number
  termLockTime: string
  monthLockWeekNo: number
  monthLockDay: number
  monthLockTime: string
  weekGoalLockDay: number
  weekGoalLockTime: string
  termLockAt?: number | null
  monthLockOverrides?: Record<string, number | null>
}
export interface MakeupRequest {
  termId: number
  weekStart: string
  userIds: number[]
  durationHours?: 12 | 24
  reason: string
  openLockedLevels?: boolean
}
export interface RevisionImpactDTO {
  snapshotId: number
  revisionNo: number
  prevRevisionNo: number
  weekStart: string
  weekProgress: number
  oldWeekProgress: number
  monthProgress: number
  oldMonthProgress: number
  termProgress: number
  oldTermProgress: number
  submissionFinalStatus: string
}
export interface LockPreviewDTO {
  previewVersion: string
  levels: Level[]
  expiresAt: number | null
  action: LockRequest['action']
  people: {
    id: number
    displayName: string
    revision: number
    status: string
    locks: LayerLocks
    missing: Level[]
    exceptions: Level[]
  }[]
  exceptions: LockPreviewDTO['people']
}
export interface FrozenDetailDTO {
  term: Pick<TermDTO, 'id' | 'name' | 'startDate' | 'endDate'>
  user: MemberDTO
  rule: Partial<Week> & Pick<Week, 'weekStart' | 'weekNo' | 'yearMonth' | 'requireDailyEachDay'>
  weekKeys: string[]
  participation: WorkbenchWeekDTO['participation']
  submission: WorkbenchWeekDTO['submission']
  termGoals: GoalDTO[]
  monthGoals: GoalDTO[]
  weekGoals: GoalDTO[]
  dailyTasks: Task[]
}
export interface RevisionPreviewDTO {
  outcomeConfirmation?: OutcomeImpactDTO
  snapshotId: number
  revisionNo: number
  previewVersion: string
  before: FrozenDetailDTO
  after: FrozenDetailDTO
  resets: Task[]
  impacts: RevisionImpactDTO[]
}
export interface RevisionHistoryDTO {
  original: FrozenDetailDTO
  current: FrozenDetailDTO
  revisionNo: number
  versions: {
    operatorId: number
    sourceSnapshotId: number
    revisionNo: number
    prevRevisionNo: number
    reason: string
    revisedAt: number
    before: FrozenDetailDTO
    after: FrozenDetailDTO
  }[]
}

export interface BrandDTO {
  title: string
  subtitle: string
  slogan: string
}
export interface MilestoneDTO {
  id: number
  termId: number
  title: string
  startDate: string
  endDate: string
  sortOrder: number
  description: string
}
export interface CultureDTO {
  termId: number
  termCode: string
  teamNickname: string
  teamManifesto: string
  sharedVision: string
  partnerLabel: string
  milestones: MilestoneDTO[]
}
export interface CultureContext {
  brand: BrandDTO
  culture: CultureDTO | null
  journey: { totalDays: number; currentDay: number; status: 'UPCOMING' | 'ACTIVE' | 'ENDED' } | null
}
export interface ModulePromptDTO {
  revision?: number
  moduleCode: ModuleCode
  promptsEnabled: boolean
  goalPrompt: string
  criteriaPrompt: string
  example: string
}
export interface GrowthVisionDTO {
  shareRevision: number
  termId: number
  userId: number
  content: string
  sharedWithPartner: boolean
  revision: number
  updatedAt: number | null
}
export interface GoalCriteria {
  successCriteria: string
  targetValue: number | null
  targetUnit: string
  sharedWithPartner: boolean
}
export interface OutcomeConfirmation {
  outcomeConfirmationVersion?: string
  confirmedGoalIds?: number[]
}
export const outcomeStatuses = [
  'UNRECORDED',
  'ACHIEVED',
  'PARTIAL',
  'NOT_YET',
  'PENDING_CONFIRM',
] as const
export interface GoalLocator {
  goalLevel: 'L1' | 'L2' | 'L3'
  periodKey: string
  goalId: number
}
export interface OutcomeFields {
  outcomeStatus: (typeof outcomeStatuses)[number]
  actualOutcome: string
  actualValue: number | null
  actualUnit: string
  occurredDate: string | null
  evidenceNote: string
  nextStepNote: string
  reflectionWeekStart: string | null
  sharedWithPartner: boolean
}
export interface OutcomeWriteRequest extends GoalLocator, Partial<OutcomeFields> {
  shareRevision?: number
  termId: number
  revision: number
  targetUserId?: number
  reason?: string
}
export interface OutcomeDTO extends OutcomeFields {
  shareRevision: number
  revision: number
  recordedAt: number | null
  recordedBy: number | null
  authorRole: 'STUDENT' | 'DIRECTOR' | null
  timing: 'SEAL_TIME' | 'POST_SEAL' | null
  goalContentSnapshot: string | null
}
export interface OutcomePair {
  sealCutoffAt: number | null
  sealedOutcome: OutcomeDTO | null
  currentOutcome: OutcomeDTO
}
export interface ShareRequest extends GoalLocator {
  shareRevision?: number
  termId: number
  kind: 'GOAL' | 'OUTCOME'
  sharedWithPartner: boolean
  revision?: number
}
export type VisionWriteRequest = { termId?: number } & (
  | { revision: number; content: string; sharedWithPartner?: boolean; shareRevision?: number }
  | ({ sharedWithPartner: boolean; content?: string } & (
      { shareRevision: number; revision?: number } | { revision: number; shareRevision?: number }
    ))
)
export interface OutcomeImpactDTO {
  goalIds: number[]
  outcomeConfirmationVersion: string
  details: (GoalLocator &
    Pick<OutcomeDTO, 'revision' | 'outcomeStatus' | 'actualOutcome' | 'actualValue' | 'actualUnit'> & {
      content: string
    })[]
}
export interface GoalOutcomeDTO extends GoalLocator, OutcomePair {
  shareRevision: number
  termId: number
  moduleCode: string
  userId: number
  content: string
  sharedWithPartner: boolean
}
export type CultureWriteRequest = Partial<Omit<CultureDTO, 'termId' | 'milestones'>> & {
  milestones?: (Pick<MilestoneDTO, 'title' | 'startDate'> & Partial<Omit<MilestoneDTO, 'termId'>>)[]
}
export type PromptWriteRequest = Partial<Omit<ModulePromptDTO, 'moduleCode'>>

export type ResponseKind = 'ASSIST' | 'REPLY' | 'DECLINE'
export type CommunityMember = Pick<MemberDTO, 'id' | 'displayName' | 'avatarBg'>
export interface PartnerPairDTO {
  id: number
  termId: number
  inviterId: number
  inviteeId: number
  coordinatorId: number | null
  inviterAcceptedAt: number | null
  inviteeAcceptedAt: number | null
  activatedAt: number | null
  endedAt: number | null
  status: 'PENDING' | 'ACTIVE' | 'DECLINED' | 'WITHDRAWN' | 'ENDED'
  createdAt: number
  updatedAt: number
  revision: number
}
export interface SupportRequestDTO {
  id: number
  termId: number
  requesterId: number
  supporterId: number
  pairId: number | null
  moduleCode: ModuleCode | null
  channel: 'PARTNER' | 'DIRECTOR' | 'COACH'
  needText: string
  preferredTime: string
  status: 'PENDING' | 'RESPONDED' | 'CLOSED' | 'WITHDRAWN'
  responseKind: ResponseKind | null
  responseText: string
  viewedAt: number | null
  respondedAt: number | null
  endedAt: number | null
  createdAt: number
  updatedAt: number
  revision: number
}
export type SupportListItem = Omit<SupportRequestDTO, 'needText' | 'preferredTime' | 'responseText'> & {
  requesterName: string
  supporterName: string
}
export interface MomentDTO {
  id: number
  termId: number
  userId: number
  displayName: string
  avatarBg: string
  moduleCode: ModuleCode | null
  kind: 'MOMENT' | 'CONTRIBUTION'
  outcomeSummary: string
  helpToOthers: string
  goal: (GoalLocator & { content: string }) | null
  createdAt: number
  updatedAt: number
  revision: number
  withdrawnAt: number | null
}
export interface TeamDTO extends CultureContext {
  features: ClassFeatures
  termId: number
  termName: string
  actions: { total: number; done: number; progress: number | null }
  isCurrent: boolean
  myMoments: Pick<MomentDTO, 'id' | 'revision' | 'outcomeSummary'>[]
  moments: MomentDTO[]
  partner: MemberDTO | null
}
export type GoalSummary = GoalLocator & { moduleCode: ModuleCode; content: string } & Omit<
    GoalCriteria,
    'sharedWithPartner'
  >
export type ResultSummary = GoalLocator & { moduleCode: ModuleCode } & Pick<
    OutcomeDTO,
    'outcomeStatus' | 'actualOutcome' | 'actualValue' | 'actualUnit' | 'recordedAt' | 'timing'
  >
export interface PartnerSharedDTO {
  partner: CommunityMember
  growthVision: string | null
  goals: GoalSummary[]
  outcomes: ResultSummary[]
  requests: SupportRequestDTO[]
}
export interface WeeklyReviewDTO extends ReviewDTO {
  weekStart: string
  weekLabel: string
  outcomes: (GoalSummary & ResultSummary)[]
}
export interface OutcomeProgressDTO {
  asOf: string
  asOfDate: string
  notice: string
  scope: 'active' | 'history'
  memberStatus?: string | null
  accountStatus?: string
  termId: number
  moduleCode: ModuleCode
  userId?: number
  goals?: (GoalSummary & ResultSummary & { revisionNo: number | null })[]
  groups: (Omit<GoalLocator, 'goalId'> & {
    totalGoals: number
    recordedCount: number
    achievedCount: number
    partialCount: number
    notYetCount: number
    pendingConfirmCount: number
    unrecordedCount: number
    sealTimeCount: number
    postSealCount: number
  })[]
}
export interface SupportQueueDTO {
  actionStatus: 'UNSUBMITTED' | 'MAKEUP_UNLOCKED' | 'OVERDUE' | 'IN_PROGRESS' | 'COMPLETED'
  coachFollowupStatus: 'NONE' | 'COMMENT' | 'FOLLOWING' | 'RESOLVED'
  supportRequestStatus: 'NONE' | 'PENDING' | 'RESPONDED'
  unplannedCommitments: { goalId: number; content: string }[]
  unplannedCommitmentCount: number
  user: CommunityMember
  weekStart: string
  submitted: boolean
  overdue: number
  done: number
  total: number
  following: boolean
  warning: QueueCardDTO | null
  status: 'NEEDS_ACTION' | 'SUPPORT_ARRANGED' | 'COMPLETED'
  requests: Pick<SupportRequestDTO, 'id' | 'status' | 'responseKind' | 'viewedAt'>[]
}

export type MemberStatus = 'ACTIVE' | 'EXITED' | 'GRADUATED'
export interface TermAccess {
  termId: number | null
  memberStatus: MemberStatus | null
  isStudent: boolean
  isCoach: boolean
  directorModules: ModuleCode[]
  enabledDirectorModules: ModuleCode[]
  isReadOnly: boolean
  allowExitedHistory: boolean
  canAccess: boolean
}
export interface ClassFeatures {
  termId: number
  themeKey: 'INDIGO' | 'TEAL' | 'AMBER'
  partnersEnabled: boolean
  supportEnabled: boolean
  momentsEnabled: boolean
  reflectionsEnabled: boolean
  journeyEnabled: boolean
  revision: number
}
export interface ClassMemberInput {
  userId: number
  isStudent?: boolean
  isCoach?: boolean
  directorModules?: ModuleCode[]
  memberStatus?: MemberStatus
  allowExitedHistory?: boolean
  sortOrder?: number
  revision?: number
}
