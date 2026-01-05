import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';

export const switchGroup = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Must be signed in');
  }

  const uid = request.auth.uid;
  const db = admin.firestore();
  const now = admin.firestore.Timestamp.now();

  try {
    await db.runTransaction(async (transaction) => {
      const userDoc = await transaction.get(db.collection('users').doc(uid));
      const userData = userDoc.data();

      // Verify user is in a group
      if (!userData?.activeGroupId) {
        throw new HttpsError('failed-precondition', 'Not currently in a group');
      }

      // Check cooldown
      if (userData.nextGroupChangeAt && now.seconds < userData.nextGroupChangeAt.seconds) {
        const cooldownEnds = userData.nextGroupChangeAt.toDate();
        throw new HttpsError(
          'failed-precondition',
          `Cooldown active. Try again after ${cooldownEnds.toISOString()}`
        );
      }

      const currentGroupId = userData.activeGroupId;

      // Get member handle for goodbye message
      const memberDoc = await transaction.get(
        db.collection('groups').doc(currentGroupId).collection('members').doc(uid)
      );
      const handle = memberDoc.data()?.handle || 'A member';

      // Remove user from current group
      transaction.update(db.collection('groups').doc(currentGroupId), {
        members: admin.firestore.FieldValue.arrayRemove(uid),
        memberCount: admin.firestore.FieldValue.increment(-1),
        openSeats: admin.firestore.FieldValue.increment(1),
        status: 'open'
      });

      transaction.delete(
        db.collection('groups').doc(currentGroupId).collection('members').doc(uid)
      );

      // Add goodbye message
      const messageId = db.collection('groups').doc(currentGroupId).collection('messages').doc().id;
      transaction.set(
        db.collection('groups').doc(currentGroupId).collection('messages').doc(messageId),
        {
          senderUid: 'system',
          senderHandle: 'System',
          text: `${handle} left the group`,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          type: 'system'
        }
      );

      // Update user with cooldown
      const nextChangeAt = admin.firestore.Timestamp.fromMillis(
        now.toMillis() + (90 * 24 * 60 * 60 * 1000) // 90 days
      );

      transaction.update(db.collection('users').doc(uid), {
        activeGroupId: null,
        status: 'seeking',
        lastGroupChangeAt: admin.firestore.FieldValue.serverTimestamp(),
        nextGroupChangeAt: nextChangeAt
      });

      // Add to seeking pool
      transaction.set(db.collection('seeking').doc(uid), {
        uid,
        seekingSince: admin.firestore.FieldValue.serverTimestamp()
      });
    });

    return { success: true, message: 'Left current group. Finding new group...' };
  } catch (error) {
    console.error('switchGroup transaction failed:', error);
    // Re-throw HttpsErrors as-is (validation errors)
    if (error instanceof HttpsError) {
      throw error;
    }
    // Wrap other errors
    throw new HttpsError(
      'internal',
      `Failed to switch group: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
});
