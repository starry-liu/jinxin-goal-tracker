export const modules = ['career', 'family', 'health', 'inspiration'] as const
export type ModuleCode = (typeof modules)[number]
export interface ClockProvider {
  now(): number
}
export interface Week {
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
  id: number
  displayName: string
  title: string
  avatarBg: string
  isAdmin: boolean
  isStudent: boolean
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
export interface GoalDTO {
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
export interface CellDTO extends LightDTO {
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
  permissions: {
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
  switcher?: (MemberDTO & { light: string | null; label?: string; weekProgress?: number | null })[]
}
export interface WeeklyChartDTO {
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
  submissionFinalStatus: string | null
  canViewDetail: boolean
  canUnlock: boolean
  daily?: DailyDTO[]
}
export interface ReportPanoramaDTO {
  notice: string
  term: TermDTO
  focusWeek: Week
  weekRules: Week[]
  kpi: ReportKpiDTO
  rows: {
    user: MemberDTO & { isDirector: boolean }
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
