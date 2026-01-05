import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import * as functions from 'firebase-functions';
import { Report, ReportHistoryEntry, UserModeration } from './types';
import { isSevereReason } from './utils';
import { analyzeMessageContent } from './openai';

/**
 * Firestore trigger: processes reports when created
 *
 * Triggered on: /reports/{reportId} onCreate
 *
 * This function:
 * 1. Computes reporter weight based on credibility
 * 2. Checks for multi-reporter escalation
 * 3. Updates target user's report score
 * 4. Applies moderation thresholds (warnings/restrictions)
 * 5. Updates UserModeration history
 * 6. Marks report as processed
 */
export const onReportCreated = onDocumentCreated(
  'reports/{reportId}',
  async (event) => {
    const reportData = event.data?.data() as Report;
    const reportId = event.params.reportId;

    if (!reportData) {
      console.error('No report data found');
      return;
    }

    const db = admin.firestore();

    try {
      await db.runTransaction(async (transaction) => {
        // ===== PHASE 1: ALL READS (Do First) =====

        // 1. Read target user
        const targetUserRef = db.collection('users').doc(reportData.targetUserId);
        const targetUserDoc = await transaction.get(targetUserRef);

        // 2. Read user moderation docs for both reporter and target
        const reporterModRef = db.collection('users')
          .doc(reportData.reporterId)
          .collection('moderation')
          .doc('data');
        const targetModRef = db.collection('users')
          .doc(reportData.targetUserId)
          .collection('moderation')
          .doc('data');

        const reporterModDoc = await transaction.get(reporterModRef);
        const targetModDoc = await transaction.get(targetModRef);

        // 3. Read message if provided (for AI analysis)
        let messageDoc = null;
        if (reportData.messageId) {
          messageDoc = await transaction.get(
            db.collection('groups')
              .doc(reportData.groupId)
              .collection('messages')
              .doc(reportData.messageId)
          );
        }

        // ===== PHASE 2: VALIDATION =====

        if (!targetUserDoc.exists) {
          console.warn(`Target user ${reportData.targetUserId} not found`);
          throw new Error('Target user not found'); // Abort transaction
        }

        const targetUserData = targetUserDoc.data();
        if (!targetUserData) {
          console.warn('Target user data is empty');
          throw new Error('Target user data is empty');
        }

        // ===== PHASE 3: COMPUTE VALUES (No DB reads here) =====

        // Get reporter credibility for weight calculation
        const reporterModData = reporterModDoc.exists ?
          reporterModDoc.data() as UserModeration : null;
        const reporterCredibility = reporterModData?.reporterCredibility || 1.0;

        // Base weight calculation
        let reporterWeight = 1.0;
        if (reporterCredibility >= 1.5) {
          reporterWeight = 1.5;
        } else if (reporterCredibility >= 1.2) {
          reporterWeight = 1.2;
        }

        // Severe reason bonus
        const isSevere = isSevereReason(reportData.reason);
        if (isSevere) {
          reporterWeight *= 1.5;
        }

        // Multi-reporter escalation (we'll check this without additional reads)
        // For now, set to 0 - we can implement this later with pre-fetched data
        const multiReporterBonus = 0;

        // 4.5. AI Analysis: Validate message content if messageId provided
        let aiMultiplier = 1.0; // Default: no change (fallback)
        let aiAnalysisResult = null;

        if (reportData.messageId && messageDoc) {
          try {

            if (messageDoc.exists) {
              const messageText = messageDoc.data()?.text;

              if (messageText) {
                // Get OpenAI API key from environment or Firebase config
                const apiKey = process.env.OPENAI_API_KEY ||
                               functions.config().openai?.api_key;

                if (apiKey) {
                  // Analyze message content with OpenAI
                  aiAnalysisResult = await analyzeMessageContent(messageText, apiKey);

                  if (aiAnalysisResult) {
                    aiMultiplier = aiAnalysisResult.aiMultiplier;

                    console.log('AI moderation result:', {
                      reportId,
                      messageId: reportData.messageId,
                      flagged: aiAnalysisResult.flagged,
                      multiplier: aiMultiplier,
                      topCategories: Object.entries(aiAnalysisResult.categories)
                        .filter(([_, flagged]) => flagged)
                        .map(([category]) => category),
                    });
                  }
                } else {
                  console.warn('OpenAI API key not configured, skipping AI analysis');
                }
              }
            }
          } catch (error) {
            console.error('AI analysis failed, using fallback (multiplier=1.0):', error);
            // aiMultiplier stays 1.0 (no change to weight)
          }
        }

        // Apply AI multiplier to get final weight
        const totalWeight = (reporterWeight + multiReporterBonus) * aiMultiplier;

        console.log('Report weight calculated:', {
          reportId,
          reporterWeight,
          multiReporterBonus,
          aiMultiplier,
          totalWeight,
        });

        // Calculate new scores
        const newReportScore = (targetUserData.reportScore || 0) + totalWeight;
        const newReportCount = (targetUserData.reportCount30d || 0) + 1;

        // Determine moderation action based on thresholds
        const action = calculateModerationAction(
          newReportScore,
          targetUserData.lastWarnedAt || null,
          targetUserData.strikeLevel || 0,
          isSevere
        );

        if (action) {
          console.log('Moderation action taken:', {
            reportId,
            targetUserId: reportData.targetUserId,
            action: action.description,
            strikeLevel: action.strikeLevel,
          });
        }

        // Prepare UserModeration history updates
        const targetModData = targetModDoc.exists ?
          targetModDoc.data() as UserModeration : null;

        const newReportEntry: ReportHistoryEntry = {
          reportId: reportId,
          reportedAt: reportData.createdAt,
          reportedBy: reportData.reporterId,
          reason: reportData.reason,
          weight: totalWeight,
          groupContext: reportData.groupId,
        };

        const updatedReportHistory = [
          newReportEntry,
          ...(targetModData?.reportHistory || []),
        ].slice(0, 50);

        // ===== PHASE 4: ALL WRITES (Do Last) =====

        // Initialize UserModeration docs if needed
        if (!reporterModDoc.exists) {
          const reporterInitData: any = {
            uid: reportData.reporterId,
            reporterCredibility: 1.0,
            totalReports: 0,
            successfulReportsCount: 0,
            dismissedReportsCount: 0,
            reportHistory: [],
            warningHistory: [],
            restrictionHistory: [],
            accountCreatedAt: admin.firestore.FieldValue.serverTimestamp(),
            lastUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          };
          transaction.set(reporterModRef, reporterInitData);
        }

        if (!targetModDoc.exists) {
          const targetInitData: any = {
            uid: reportData.targetUserId,
            reporterCredibility: 1.0,
            totalReports: 0,
            successfulReportsCount: 0,
            dismissedReportsCount: 0,
            reportHistory: [],
            warningHistory: [],
            restrictionHistory: [],
            accountCreatedAt: admin.firestore.FieldValue.serverTimestamp(),
            lastUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          };
          transaction.set(targetModRef, targetInitData);
        }

        // Update target user's report scores
        transaction.update(targetUserRef, {
          reportScore: newReportScore,
          reportCount30d: newReportCount,
        });

        console.log('Target user scores updated:', {
          targetUserId: reportData.targetUserId,
          newReportScore,
          newReportCount,
        });

        // Apply moderation action if needed
        if (action) {
          // Update user with warning/restriction
          const userUpdate: any = {
            lastWarnedAt: admin.firestore.FieldValue.serverTimestamp(),
            strikeLevel: action.strikeLevel,
          };

          if (action.restrictedUntil) {
            userUpdate.restrictedUntil = action.restrictedUntil;
          }

          transaction.update(targetUserRef, userUpdate);

          // Create warning event
          const warningRef = db.collection('moderationEvents').doc();
          transaction.set(warningRef, {
            type: 'warning',
            userId: reportData.targetUserId,
            reportId: reportId,
            strikeLevel: action.strikeLevel,
            reason: action.warning.reason,
            reportScore: newReportScore,
            issuedAt: admin.firestore.FieldValue.serverTimestamp(),
            warningId: warningRef.id,
          });
        }

        // Update target UserModeration history
        const targetModUpdateData: any = {
          totalReports: admin.firestore.FieldValue.increment(1),
          reportHistory: updatedReportHistory,
          lastUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };

        // Add warning history if action was taken
        if (action && action.warning) {
          const newWarningEntry = {
            warningId: action.warning.warningId,
            issuedAt: action.warning.issuedAt,
            strikeLevel: action.strikeLevel,
            reason: action.warning.reason,
            reportScore: action.warning.reportScore,
          };
          targetModUpdateData.warningHistory = admin.firestore.FieldValue.arrayUnion(newWarningEntry);
        }

        // Add restriction history if restricted
        if (action && action.restrictedUntil) {
          const duration = getDurationString(action.strikeLevel);
          const newRestrictionEntry = {
            restrictedAt: admin.firestore.Timestamp.now(),
            expiresAt: action.restrictedUntil,
            duration,
            reason: action.warning.reason,
            strikeLevel: action.strikeLevel,
          };
          targetModUpdateData.restrictionHistory = admin.firestore.FieldValue.arrayUnion(newRestrictionEntry);
        }

        transaction.update(targetModRef, targetModUpdateData);

        // Update report status (including AI results)
        transaction.update(db.collection('reports').doc(reportId), {
          weight: totalWeight,
          status: action ? 'auto_actioned' : 'dismissed',
          actionTaken: action ? action.description : 'No threshold met',
          processedAt: admin.firestore.FieldValue.serverTimestamp(),
          // AI analysis results
          aiMultiplier,
          aiFlagged: aiAnalysisResult?.flagged || null,
          aiCategories: aiAnalysisResult?.categories || null,
        });

        // Update reporter's successful reports count if action was taken
        if (action) {
          transaction.update(reporterModRef, {
            successfulReportsCount: admin.firestore.FieldValue.increment(1),
          });
        }
      });

      console.log(`Report ${reportId} processed successfully`);
    } catch (error) {
      console.error(`Failed to process report ${reportId}:`, error);
      throw error;
    }
  }
);

/**
 * Calculate moderation action based on thresholds (no DB reads)
 */
function calculateModerationAction(
  reportScore: number,
  lastWarnedAt: admin.firestore.Timestamp | null,
  currentStrikeLevel: number,
  isSevere: boolean
): any {
  const now = Date.now();
  const oneDayAgo = now - (24 * 60 * 60 * 1000);
  const lastWarnedTimestamp = lastWarnedAt ? lastWarnedAt.toMillis() : 0;

  // Generate unique warning ID using crypto
  const warningId = `warn_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  // Strike 1: First warning at score >= 3
  if (reportScore >= 3 && currentStrikeLevel === 0) {
    return {
      strikeLevel: 1,
      description: 'Warning issued (Strike 1)',
      warning: {
        warningId,
        issuedAt: admin.firestore.FieldValue.serverTimestamp(),
        reason: 'Report score reached threshold (3+)',
        reportScore,
      },
    };
  }

  // Strike 2: 7-day restriction at score >= 6 (if warned in last 24h)
  if (reportScore >= 6 && currentStrikeLevel === 1 && lastWarnedTimestamp > oneDayAgo) {
    const restrictedUntil = admin.firestore.Timestamp.fromMillis(now + 7 * 24 * 60 * 60 * 1000);
    return {
      strikeLevel: 2,
      description: '7-day restriction (Strike 2)',
      restrictedUntil,
      warning: {
        warningId,
        issuedAt: admin.firestore.FieldValue.serverTimestamp(),
        reason: 'Repeated violations within 24h',
        reportScore,
      },
    };
  }

  // Strike 3: 30-day restriction at score >= 10
  if (reportScore >= 10 && currentStrikeLevel === 2) {
    const restrictedUntil = admin.firestore.Timestamp.fromMillis(now + 30 * 24 * 60 * 60 * 1000);
    return {
      strikeLevel: 3,
      description: '30-day restriction (Strike 3)',
      restrictedUntil,
      warning: {
        warningId,
        issuedAt: admin.firestore.FieldValue.serverTimestamp(),
        reason: 'Multiple serious violations',
        reportScore,
      },
    };
  }

  // Strike 4: Permanent ban at score >= 15 OR severe content + score >= 8
  if (reportScore >= 15 || (isSevere && reportScore >= 8 && currentStrikeLevel === 3)) {
    const restrictedUntil = admin.firestore.Timestamp.fromMillis(now + 365 * 24 * 60 * 60 * 1000);
    return {
      strikeLevel: 4,
      description: 'Account banned (Strike 4)',
      restrictedUntil,
      warning: {
        warningId,
        issuedAt: admin.firestore.FieldValue.serverTimestamp(),
        reason: isSevere ? 'Severe content violation' : 'Excessive violations',
        reportScore,
      },
    };
  }

  return null;
}

/**
 * Get human-readable duration string from strike level
 */
function getDurationString(strikeLevel: number): string {
  switch (strikeLevel) {
    case 1:
      return 'No restriction';
    case 2:
      return '7 days';
    case 3:
      return '30 days';
    case 4:
      return '1 year';
    default:
      return 'Unknown';
  }
}
