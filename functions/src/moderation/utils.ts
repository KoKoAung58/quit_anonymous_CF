import * as admin from 'firebase-admin';
import { Firestore, Transaction, Timestamp } from 'firebase-admin/firestore';
import {
  ReportReason,
  ModerationAction,
  Warning,
  ModerationEvent,
  UserModeration,
} from './types';

/**
 * Get base weight for a report reason
 */
export function getReasonBaseWeight(reason: ReportReason): number {
  const severeReasons = [
    ReportReason.THREATS,
    ReportReason.DOXXING,
    ReportReason.MINORS,
    ReportReason.SELF_HARM,
    ReportReason.HARASSMENT,
    ReportReason.HATE_SPEECH,
    ReportReason.SPAM,
    ReportReason.SCAM,
  ];

  return severeReasons.includes(reason) ? 1.0 : 0.5;
}

/**
 * Check if a report reason is severe (requires immediate action)
 */
export function isSevereReason(reason: ReportReason): boolean {
  return [
    ReportReason.THREATS,
    ReportReason.DOXXING,
    ReportReason.MINORS,
    ReportReason.SELF_HARM,
  ].includes(reason);
}

/**
 * Compute reporter weight based on account age and credibility
 */
export async function computeReporterWeight(
  transaction: Transaction,
  reporterId: string,
  reason: ReportReason,
  db: Firestore
): Promise<number> {
  const reporterModRef = db.collection('userModeration').doc(reporterId);
  const reporterModDoc = await transaction.get(reporterModRef);

  let weight = getReasonBaseWeight(reason);

  if (!reporterModDoc.exists) {
    return weight; // New reporter, use base weight
  }

  const reporterModData = reporterModDoc.data() as UserModeration;

  // Check account age
  const accountAge = Date.now() - reporterModData.accountCreatedAt.toMillis();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  if (accountAge < sevenDaysMs) {
    weight *= 0.25; // New account penalty
  }

  // Check credibility
  const credibility = reporterModData.reporterCredibility || 1.0;
  if (credibility < 0.5) {
    weight *= 0.25; // Low credibility penalty
  }

  return Math.max(0.125, weight); // Minimum weight
}

/**
 * Check for multi-reporter escalation and return bonus weight
 */
export async function checkMultiReporterEscalation(
  transaction: Transaction,
  targetUserId: string,
  currentReporterId: string,
  db: Firestore
): Promise<number> {
  const oneDayAgo = Timestamp.fromMillis(
    Date.now() - (24 * 60 * 60 * 1000)
  );

  const recentReportsSnapshot = await transaction.get(
    db.collection('reports')
      .where('targetUserId', '==', targetUserId)
      .where('createdAt', '>', oneDayAgo)
  );

  const uniqueReporters = new Set<string>();
  recentReportsSnapshot.docs.forEach((doc) => {
    const reporterId = doc.data().reporterId;
    if (reporterId !== currentReporterId) {
      uniqueReporters.add(reporterId);
    }
  });

  const reporterCount = uniqueReporters.size + 1; // +1 for current reporter

  if (reporterCount >= 5) return 5.0; // Immediate escalation
  if (reporterCount >= 3) return 2.0; // Bonus escalation
  return 0;
}

/**
 * Apply moderation thresholds and create warnings/restrictions
 */
export async function applyModerationThresholds(
  transaction: Transaction,
  targetUserId: string,
  newReportScore: number,
  lastWarnedAt: Timestamp | null,
  currentStrikeLevel: number,
  isSevere: boolean,
  db: Firestore
): Promise<ModerationAction | null> {
  const now = Timestamp.now();
  const userRef = db.collection('users').doc(targetUserId);

  // Severe content immediate action
  if (isSevere && newReportScore >= 1) {
    const restrictedUntil = Timestamp.fromMillis(
      now.toMillis() + (30 * 24 * 60 * 60 * 1000) // 30 days
    );

    transaction.update(userRef, {
      strikeLevel: 3,
      restrictedUntil,
      lastWarnedAt: now,
      warningCount: admin.firestore.FieldValue.increment(1),
    });

    const warning = await createWarning(
      transaction,
      targetUserId,
      3,
      'Severe content violation detected',
      newReportScore,
      restrictedUntil,
      db
    );

    await createModerationEvent(
      transaction,
      targetUserId,
      'restriction',
      3,
      restrictedUntil,
      'Your account has been restricted for 30 days due to severe content violations.',
      'Severe content violation detected',
      warning.warningId,
      newReportScore,
      db
    );

    return {
      strikeLevel: 3,
      restrictedUntil,
      warning,
      description: 'Severe content: 30-day restriction applied',
    };
  }

  // Threshold 4: Permanent restriction
  if (newReportScore >= 20 && currentStrikeLevel < 4) {
    const restrictedUntil = Timestamp.fromMillis(
      now.toMillis() + (365 * 24 * 60 * 60 * 1000) // 365 days
    );

    transaction.update(userRef, {
      strikeLevel: 4,
      restrictedUntil,
      lastWarnedAt: now,
      warningCount: admin.firestore.FieldValue.increment(1),
    });

    const warning = await createWarning(
      transaction,
      targetUserId,
      4,
      'Repeated severe violations - extended restriction',
      newReportScore,
      restrictedUntil,
      db
    );

    await createModerationEvent(
      transaction,
      targetUserId,
      'restriction',
      4,
      restrictedUntil,
      'Your account has been restricted for 1 year due to repeated severe violations.',
      'Repeated severe violations',
      warning.warningId,
      newReportScore,
      db
    );

    return {
      strikeLevel: 4,
      restrictedUntil,
      warning,
      description: 'Strike 4: 365-day restriction applied',
    };
  }

  // Threshold 3: 30-day restriction
  if (newReportScore >= 10 && currentStrikeLevel < 3) {
    const restrictedUntil = Timestamp.fromMillis(
      now.toMillis() + (30 * 24 * 60 * 60 * 1000)
    );

    transaction.update(userRef, {
      strikeLevel: 3,
      restrictedUntil,
      lastWarnedAt: now,
      warningCount: admin.firestore.FieldValue.increment(1),
    });

    const warning = await createWarning(
      transaction,
      targetUserId,
      3,
      'Multiple community guideline violations',
      newReportScore,
      restrictedUntil,
      db
    );

    await createModerationEvent(
      transaction,
      targetUserId,
      'restriction',
      3,
      restrictedUntil,
      'Your account has been restricted for 30 days due to multiple community guideline violations.',
      'Multiple community guideline violations',
      warning.warningId,
      newReportScore,
      db
    );

    return {
      strikeLevel: 3,
      restrictedUntil,
      warning,
      description: 'Strike 3: 30-day restriction applied',
    };
  }

  // Threshold 2: 7-day restriction + warning
  if (newReportScore >= 6 && currentStrikeLevel < 2) {
    // Check cooldown: at least 24 hours since last warning
    if (lastWarnedAt) {
      const hoursSinceWarn = (now.toMillis() - lastWarnedAt.toMillis()) / (1000 * 60 * 60);
      if (hoursSinceWarn < 24) {
        return null; // Within cooldown, skip action
      }
    }

    const restrictedUntil = Timestamp.fromMillis(
      now.toMillis() + (7 * 24 * 60 * 60 * 1000)
    );

    transaction.update(userRef, {
      strikeLevel: 2,
      restrictedUntil,
      lastWarnedAt: now,
      warningCount: admin.firestore.FieldValue.increment(1),
    });

    const warning = await createWarning(
      transaction,
      targetUserId,
      2,
      'Community guideline violations - temporary restriction',
      newReportScore,
      restrictedUntil,
      db
    );

    await createModerationEvent(
      transaction,
      targetUserId,
      'restriction',
      2,
      restrictedUntil,
      'Your account has been temporarily restricted for 7 days due to community guideline violations.',
      'Community guideline violations',
      warning.warningId,
      newReportScore,
      db
    );

    return {
      strikeLevel: 2,
      restrictedUntil,
      warning,
      description: 'Strike 2: 7-day restriction + warning',
    };
  }

  // Threshold 1: First warning
  if (newReportScore >= 3 && currentStrikeLevel < 1) {
    // Check cooldown: at least 7 days since last warning
    if (lastWarnedAt) {
      const daysSinceWarn = (now.toMillis() - lastWarnedAt.toMillis()) / (1000 * 60 * 60 * 24);
      if (daysSinceWarn < 7) {
        return null; // Within cooldown, skip action
      }
    }

    transaction.update(userRef, {
      strikeLevel: 1,
      lastWarnedAt: now,
      warningCount: admin.firestore.FieldValue.increment(1),
    });

    const warning = await createWarning(
      transaction,
      targetUserId,
      1,
      'Community guideline violation - first warning',
      newReportScore,
      null,
      db
    );

    await createModerationEvent(
      transaction,
      targetUserId,
      'warning',
      1,
      undefined,
      'You have received a warning for violating community guidelines. Further violations may result in restrictions.',
      'Community guideline violation',
      warning.warningId,
      newReportScore,
      db
    );

    return {
      strikeLevel: 1,
      warning,
      description: 'Strike 1: Warning issued',
    };
  }

  return null; // No threshold met
}

/**
 * Create a warning document
 */
async function createWarning(
  transaction: Transaction,
  userId: string,
  strikeLevel: 1 | 2 | 3 | 4,
  reason: string,
  reportScore: number,
  expiresAt: Timestamp | null,
  db: Firestore
): Promise<Warning> {
  const warningRef = db
    .collection('users')
    .doc(userId)
    .collection('warnings')
    .doc();

  const messages: Record<number, string> = {
    1: 'You have received a warning for violating community guidelines. Further violations may result in restrictions.',
    2: 'Your account has been temporarily restricted for 7 days due to repeated community guideline violations.',
    3: 'Your account has been restricted for 30 days due to serious violations of community guidelines.',
    4: 'Your account has been restricted for an extended period due to repeated severe violations.',
  };

  const warning: Warning = {
    warningId: warningRef.id,
    issuedAt: admin.firestore.FieldValue.serverTimestamp() as Timestamp,
    strikeLevel,
    reason,
    reportScore,
    expiresAt: expiresAt || undefined,
    message: messages[strikeLevel],
  };

  transaction.set(warningRef, warning);

  return warning;
}

/**
 * Create a moderation event for client notifications
 */
async function createModerationEvent(
  transaction: Transaction,
  userId: string,
  type: 'warning' | 'restriction' | 'restriction_lifted',
  strikeLevel: number | undefined,
  restrictedUntil: Timestamp | undefined,
  message: string,
  reason: string,
  warningId: string | undefined,
  reportScore: number | undefined,
  db: Firestore
): Promise<void> {
  const eventRef = db
    .collection('users')
    .doc(userId)
    .collection('moderationEvents')
    .doc();

  const event: ModerationEvent = {
    eventId: eventRef.id,
    type,
    createdAt: admin.firestore.FieldValue.serverTimestamp() as Timestamp,
    seen: false,
    strikeLevel,
    restrictedUntil,
    message,
    reason,
    warningId,
    reportScore,
  };

  transaction.set(eventRef, event);
}

/**
 * Ensure user moderation document exists and initialize if needed
 */
export async function ensureUserModerationExists(
  transaction: Transaction,
  userId: string,
  db: Firestore
): Promise<void> {
  const userModRef = db.collection('userModeration').doc(userId);
  const userModDoc = await transaction.get(userModRef);

  if (!userModDoc.exists) {
    // Get user's account creation time from Auth
    let accountCreatedAt: Timestamp;
    try {
      const userRecord = await admin.auth().getUser(userId);
      accountCreatedAt = Timestamp.fromDate(new Date(userRecord.metadata.creationTime));
    } catch (error) {
      // Fallback to current time if user not found
      accountCreatedAt = Timestamp.now();
    }

    const initialUserMod: UserModeration = {
      uid: userId,
      totalReports: 0,
      accountCreatedAt,
      reportHistory: [],
      warningHistory: [],
      restrictionHistory: [],
      reporterCredibility: 1.0,
      dismissedReportsCount: 0,
      successfulReportsCount: 0,
      lastUpdatedAt: admin.firestore.FieldValue.serverTimestamp() as Timestamp,
    };

    transaction.set(userModRef, initialUserMod);
  }
}
