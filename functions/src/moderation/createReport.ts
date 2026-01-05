import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { CreateReportInput, CreateReportOutput, ReportReason } from './types';

/**
 * HTTPS Callable function for clients to submit reports
 *
 * This function validates the report and creates a document in /reports collection
 * which triggers onReportCreated for processing
 */
export const createReport = onCall<CreateReportInput>(
  async (request): Promise<CreateReportOutput> => {
    // 1. Validate authentication
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Must be signed in to submit reports');
    }

    const reporterId = request.auth.uid;
    const { targetUserId, groupId, messageId, reason, details } = request.data;
    const db = admin.firestore();

    // 2. Validate inputs
    if (!targetUserId || !groupId || !reason) {
      throw new HttpsError('invalid-argument', 'Missing required fields: targetUserId, groupId, reason');
    }

    // 3. Prevent self-reporting
    if (reporterId === targetUserId) {
      throw new HttpsError('invalid-argument', 'Cannot report yourself');
    }

    // 4. Validate reason
    if (!Object.values(ReportReason).includes(reason as ReportReason)) {
      throw new HttpsError('invalid-argument', `Invalid report reason: ${reason}`);
    }

    // 5. Check group exists
    const groupDoc = await db.collection('groups').doc(groupId).get();
    if (!groupDoc.exists) {
      throw new HttpsError('not-found', 'Group not found');
    }

    const groupData = groupDoc.data();
    if (!groupData) {
      throw new HttpsError('not-found', 'Group data not found');
    }

    // 6. Verify both users are members of the group
    if (!groupData.members || !Array.isArray(groupData.members)) {
      throw new HttpsError('failed-precondition', 'Invalid group members data');
    }

    if (!groupData.members.includes(reporterId)) {
      throw new HttpsError(
        'permission-denied',
        'You must be a member of the group to report users'
      );
    }

    if (!groupData.members.includes(targetUserId)) {
      throw new HttpsError(
        'permission-denied',
        'Reported user is not a member of this group'
      );
    }

    // 7. Get handles from group members
    const reporterMemberDoc = await db
      .collection('groups')
      .doc(groupId)
      .collection('members')
      .doc(reporterId)
      .get();

    const targetMemberDoc = await db
      .collection('groups')
      .doc(groupId)
      .collection('members')
      .doc(targetUserId)
      .get();

    const reporterHandle = reporterMemberDoc.data()?.handle || 'Anonymous';
    const targetHandle = targetMemberDoc.data()?.handle || 'Anonymous';

    // 8. Check for duplicate reports (same reporter + target in last 24h)
    const oneDayAgo = admin.firestore.Timestamp.fromMillis(
      Date.now() - (24 * 60 * 60 * 1000)
    );

    const duplicateCheck = await db
      .collection('reports')
      .where('reporterId', '==', reporterId)
      .where('targetUserId', '==', targetUserId)
      .where('createdAt', '>', oneDayAgo)
      .limit(1)
      .get();

    if (!duplicateCheck.empty) {
      throw new HttpsError(
        'already-exists',
        'You have already reported this user in the last 24 hours'
      );
    }

    // 9. If messageId provided, verify it exists (allow reporting deleted messages)
    if (messageId) {
      const messageDoc = await db
        .collection('groups')
        .doc(groupId)
        .collection('messages')
        .doc(messageId)
        .get();

      if (!messageDoc.exists) {
        // Message was deleted or doesn't exist - log warning but allow report
        console.warn(`Message ${messageId} not found, but allowing report to proceed`);
      } else {
        // Verify message is from target user
        if (messageDoc.data()?.senderUid !== targetUserId) {
          throw new HttpsError(
            'invalid-argument',
            'Message is not from the reported user'
          );
        }
      }
    }

    // 10. Create report document
    const reportRef = db.collection('reports').doc();

    await reportRef.set({
      targetType: messageId ? 'message' : 'user',
      targetUserId,
      targetHandle,
      groupId,
      messageId: messageId || null,
      reporterId,
      reporterHandle,
      reason,
      details: details ? details.substring(0, 500) : null, // Max 500 chars
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      weight: 0, // Will be computed by onReportCreated trigger
      status: 'new',
    });

    console.log('Report created:', {
      reportId: reportRef.id,
      targetUserId,
      reporterId,
      reason,
    });

    return {
      success: true,
      reportId: reportRef.id,
    };
  }
);
