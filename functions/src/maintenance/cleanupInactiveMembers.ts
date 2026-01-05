import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { generateRandomHandle } from '../utils/randomHandle';

export const cleanupInactiveMembers = onSchedule(
  {
    schedule: '0 3 * * *',  // Daily at 3 AM UTC
    timeZone: 'UTC'
  },
  async (event) => {
    const db = admin.firestore();
    const now = admin.firestore.Timestamp.now();
    const inactiveThreshold = admin.firestore.Timestamp.fromMillis(
      now.toMillis() - (14 * 24 * 60 * 60 * 1000) // 14 days
    );

    // Find inactive users
    const inactiveUsersSnapshot = await db
      .collection('users')
      .where('lastActiveAt', '<', inactiveThreshold)
      .where('status', '==', 'in_group')
      .get();

    const batch = db.batch();
    const groupsToRefill: Set<string> = new Set();

    for (const userDoc of inactiveUsersSnapshot.docs) {
      const uid = userDoc.id;
      const userData = userDoc.data();
      const groupId = userData.activeGroupId;

      if (!groupId) continue;

      groupsToRefill.add(groupId);

      // Get member handle
      const memberDoc = await db
        .collection('groups').doc(groupId)
        .collection('members').doc(uid)
        .get();
      const handle = memberDoc.data()?.handle || 'A member';

      // Remove from group
      batch.update(db.collection('groups').doc(groupId), {
        members: admin.firestore.FieldValue.arrayRemove(uid),
        memberCount: admin.firestore.FieldValue.increment(-1),
        openSeats: admin.firestore.FieldValue.increment(1),
        status: 'open'
      });

      batch.delete(
        db.collection('groups').doc(groupId).collection('members').doc(uid)
      );

      // Update user
      batch.update(db.collection('users').doc(uid), {
        activeGroupId: null,
        status: 'paused'
      });

      // Add system message
      const messageId = db.collection('groups').doc(groupId).collection('messages').doc().id;
      batch.set(
        db.collection('groups').doc(groupId).collection('messages').doc(messageId),
        {
          senderUid: 'system',
          senderHandle: 'System',
          text: `${handle} was removed due to inactivity`,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          type: 'system'
        }
      );
    }

    await batch.commit();

    // Refill open groups
    for (const groupId of groupsToRefill) {
      await refillGroup(groupId);
    }

    console.log(`Cleaned up ${inactiveUsersSnapshot.size} inactive members`);
  });

async function refillGroup(groupId: string) {
  const db = admin.firestore();
  const groupDoc = await db.collection('groups').doc(groupId).get();
  const groupData = groupDoc.data();

  if (!groupData || groupData.memberCount >= 4) return;

  const openSeats = 4 - groupData.memberCount;

  // Get seekers to fill seats
  const seekersSnapshot = await db
    .collection('seeking')
    .orderBy('seekingSince', 'asc')
    .limit(openSeats)
    .get();

  await db.runTransaction(async (transaction) => {
    for (const seekerDoc of seekersSnapshot.docs) {
      const uid = seekerDoc.id;
      await addUserToGroup(transaction, uid, groupId, groupData);
    }
  });
}

async function addUserToGroup(transaction: FirebaseFirestore.Transaction, uid: string, groupId: string, groupData: any) {
  const handle = generateRandomHandle();
  const db = admin.firestore();

  transaction.update(db.collection('groups').doc(groupId), {
    members: admin.firestore.FieldValue.arrayUnion(uid),
    memberCount: admin.firestore.FieldValue.increment(1),
    openSeats: admin.firestore.FieldValue.increment(-1),
    status: groupData.memberCount + 1 >= 4 ? 'full' : 'open',
    lastFilledAt: admin.firestore.FieldValue.serverTimestamp()
  });

  transaction.set(db.collection('groups').doc(groupId).collection('members').doc(uid), {
    handle,
    joinedAt: admin.firestore.FieldValue.serverTimestamp(),
    lastActiveAt: admin.firestore.FieldValue.serverTimestamp(),
    role: 'member'
  });

  transaction.update(db.collection('users').doc(uid), {
    activeGroupId: groupId,
    status: 'in_group',
    lastActiveAt: admin.firestore.FieldValue.serverTimestamp()
  });

  transaction.delete(db.collection('seeking').doc(uid));

  const messageId = db.collection('groups').doc(groupId).collection('messages').doc().id;
  transaction.set(db.collection('groups').doc(groupId).collection('messages').doc(messageId), {
    senderUid: 'system',
    senderHandle: 'System',
    text: `${handle} joined the group`,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    type: 'system'
  });
}
