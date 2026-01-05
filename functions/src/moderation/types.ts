import { Timestamp } from 'firebase-admin/firestore';

/**
 * Report reason categories with associated base weights
 */
export enum ReportReason {
  SPAM = 'spam',                    // Base weight: 1.0
  HARASSMENT = 'harassment',        // Base weight: 1.0
  THREATS = 'threats',              // Base weight: 1.0, immediate action
  DOXXING = 'doxxing',              // Base weight: 1.0, immediate action
  MINORS = 'minors',                // Base weight: 1.0, immediate action
  SELF_HARM = 'self_harm',          // Base weight: 1.0, immediate action
  HATE_SPEECH = 'hate_speech',      // Base weight: 1.0
  SCAM = 'scam',                    // Base weight: 1.0
  OFF_TOPIC = 'off_topic',          // Base weight: 0.5
  OTHER = 'other'                   // Base weight: 0.5
}

/**
 * Report document stored in /reports/{reportId}
 */
export interface Report {
  reportId: string;

  // Target Information
  targetType: 'user' | 'group' | 'message';
  targetUserId: string;             // UID of reported user
  targetHandle: string;             // Anonymous handle at time of report
  groupId: string;                  // Context where report occurred
  messageId?: string;               // If reporting specific message

  // Reporter Information
  reporterId: string;               // UID of reporter
  reporterHandle: string;           // Reporter's anonymous handle

  // Report Details
  reason: ReportReason;
  details?: string;                 // Optional description (max 500 chars)
  createdAt: Timestamp;

  // Computed Server-Side
  weight: number;                   // 0.25 to 5.0 based on credibility
  status: 'new' | 'auto_actioned' | 'dismissed';
  actionTaken?: string;             // Description of action if any
  processedAt?: Timestamp;          // When action was taken

  // AI Analysis Results (Optional)
  aiMultiplier?: number;            // 1.5 (confirmed), 1.0 (uncertain), or 0.1 (clean)
  aiFlagged?: boolean;              // Did AI flag content as violating?
  aiCategories?: {                  // Which categories AI detected
    harassment?: boolean;
    hate?: boolean;
    'self-harm'?: boolean;
    sexual?: boolean;
    violence?: boolean;
  };
}

/**
 * User moderation data stored in /userModeration/{uid}
 */
export interface UserModeration {
  uid: string;
  totalReports: number;             // Lifetime count
  accountCreatedAt: Timestamp;      // For reporter weight calculation

  // History arrays
  reportHistory: ReportHistoryEntry[];
  warningHistory: WarningHistoryEntry[];
  restrictionHistory: RestrictionHistoryEntry[];

  // Reporter Credibility
  reporterCredibility: number;      // 0.0 to 1.0, starts at 1.0
  dismissedReportsCount: number;    // Count of false reports
  successfulReportsCount: number;   // Count of reports that led to action

  lastUpdatedAt: Timestamp;
}

/**
 * Report history entry
 */
export interface ReportHistoryEntry {
  reportId: string;
  reportedAt: Timestamp;
  reportedBy: string;               // Reporter UID
  reason: ReportReason;
  weight: number;
  groupContext: string;             // Group where it happened
}

/**
 * Warning history entry
 */
export interface WarningHistoryEntry {
  warningId: string;
  issuedAt: Timestamp;
  strikeLevel: number;
  reason: string;
  reportScore: number;              // Score at time of warning
}

/**
 * Restriction history entry
 */
export interface RestrictionHistoryEntry {
  restrictedAt: Timestamp;
  expiresAt: Timestamp;
  duration: string;                 // Human-readable: "7 days"
  reason: string;
  strikeLevel: number;
}

/**
 * Warning document stored in /users/{uid}/warnings/{warningId}
 */
export interface Warning {
  warningId: string;
  issuedAt: Timestamp;
  strikeLevel: 1 | 2 | 3 | 4;
  reason: string;
  reportScore: number;
  expiresAt?: Timestamp;            // If restriction applied
  message: string;                  // User-facing message
}

/**
 * Moderation event for client notifications
 * Stored in /users/{uid}/moderationEvents/{eventId}
 */
export interface ModerationEvent {
  eventId: string;
  type: 'warning' | 'restriction' | 'restriction_lifted';
  createdAt: Timestamp;
  seen: boolean;                    // Default: false

  // Event Details
  strikeLevel?: number;
  restrictedUntil?: Timestamp;
  message: string;                  // User-facing notification text
  reason: string;

  // Linked Data
  warningId?: string;
  reportScore?: number;
}

/**
 * Moderation action result from threshold application
 */
export interface ModerationAction {
  strikeLevel: number;
  restrictedUntil?: Timestamp;
  warning: Warning;
  description: string;
}

/**
 * Input for createReport callable function
 */
export interface CreateReportInput {
  targetUserId: string;
  groupId: string;
  messageId?: string;
  reason: ReportReason;
  details?: string;
}

/**
 * Output from createReport callable function
 */
export interface CreateReportOutput {
  success: boolean;
  reportId: string;
}
