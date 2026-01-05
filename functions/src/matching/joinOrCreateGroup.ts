import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { generateRandomHandle } from '../utils/randomHandle';

export const joinOrCreateGroup = onCall(async (request) => {
  // 1. Validate authentication
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Must be signed in');
  }

  const uid = request.auth.uid;
  const db = admin.firestore();

  // 2. Check if user already in a group
  const userDoc = await db.collection('users').doc(uid).get();
  const userData = userDoc.data();

  if (userData?.activeGroupId) {
    return {
      success: true,
      groupId: userData.activeGroupId,
      alreadyInGroup: true
    };
  }

  // 2.5. Check moderation restriction
  if (userData?.restrictedUntil) {
    const now = admin.firestore.Timestamp.now();
    if (now.seconds < userData.restrictedUntil.seconds) {
      // Restriction is still active
      const restrictionEnds = userData.restrictedUntil.toDate();
      throw new HttpsError(
        'failed-precondition',
        `Account restricted due to community guidelines violation. ` +
        `Restriction expires: ${restrictionEnds.toISOString()}`
      );
    } else {
      // Restriction expired, clear it
      await db.collection('users').doc(uid).update({
        restrictedUntil: null
      });
    }
  }

  // 3. Check cooldown eligibility
  if (userData?.nextGroupChangeAt) {
    const now = admin.firestore.Timestamp.now();
    if (now.seconds < userData.nextGroupChangeAt.seconds) {
      const cooldownEnds = userData.nextGroupChangeAt.toDate();
      throw new HttpsError(
        'failed-precondition',
        `Cooldown active. Try again after ${cooldownEnds.toISOString()}`
      );
    }
  }

  // 4. Run transaction to find/create group
  try {
    const result = await db.runTransaction(async (transaction) => {
      // Try to find existing open group (prefer lowest memberCount >= 2)
      const openGroupsSnapshot = await transaction.get(
        db.collection('groups')
          .where('status', '==', 'open')
          .where('memberCount', '<', 4)
          .orderBy('memberCount', 'asc')
          .orderBy('createdAt', 'asc')
          .limit(1)
      );

      if (!openGroupsSnapshot.empty) {
        // Found open group - add user to it
        const groupDoc = openGroupsSnapshot.docs[0];
        const groupData = groupDoc.data();
        return await addUserToGroup(transaction, uid, groupDoc.id, groupData);
      }

      // No open group - try to create new group with another seeker
      const seekersSnapshot = await transaction.get(
        db.collection('seeking')
          .where('uid', '!=', uid)
          .orderBy('uid')
          .orderBy('seekingSince', 'asc')
          .limit(1)
      );

      if (!seekersSnapshot.empty) {
        // Found another seeker - create new group with both users
        const otherUid = seekersSnapshot.docs[0].id;
        return await createNewGroup(transaction, [uid, otherUid]);
      }

      // No other seekers - add current user to seeking pool
      transaction.set(db.collection('seeking').doc(uid), {
        uid,
        seekingSince: admin.firestore.FieldValue.serverTimestamp()
      });

      transaction.update(db.collection('users').doc(uid), {
        status: 'seeking',
        lastActiveAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return { success: true, queued: true };
    });

    return result;
  } catch (error) {
    console.error('joinOrCreateGroup transaction failed:', error);
    throw new HttpsError(
      'internal',
      `Failed to join/create group: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
});

// Helper: Add user to existing group
async function addUserToGroup(transaction: FirebaseFirestore.Transaction, uid: string, groupId: string, groupData: any) {
  const handle = generateRandomHandle();
  const db = admin.firestore();

  // Update group
  transaction.update(db.collection('groups').doc(groupId), {
    members: admin.firestore.FieldValue.arrayUnion(uid),
    memberCount: admin.firestore.FieldValue.increment(1),
    openSeats: admin.firestore.FieldValue.increment(-1),
    status: groupData.memberCount + 1 >= 4 ? 'full' : 'open',
    lastFilledAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // Add member metadata
  transaction.set(db.collection('groups').doc(groupId).collection('members').doc(uid), {
    handle,
    joinedAt: admin.firestore.FieldValue.serverTimestamp(),
    lastActiveAt: admin.firestore.FieldValue.serverTimestamp(),
    role: 'member'
  });

  // Update user
  transaction.update(db.collection('users').doc(uid), {
    activeGroupId: groupId,
    status: 'in_group',
    lastActiveAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // Remove from seeking
  transaction.delete(db.collection('seeking').doc(uid));

  // Add system message
  const messageId = db.collection('groups').doc(groupId).collection('messages').doc().id;
  transaction.set(db.collection('groups').doc(groupId).collection('messages').doc(messageId), {
    senderUid: 'system',
    senderHandle: 'System',
    text: `${handle} joined the group`,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    type: 'system'
  });

  return { success: true, groupId, handle };
}

// Helper: Create new group with initial members
async function createNewGroup(transaction: FirebaseFirestore.Transaction, memberUids: string[]) {
  const db = admin.firestore();
  const groupId = db.collection('groups').doc().id;
  const handles = memberUids.map(() => generateRandomHandle());

  // Create group
  transaction.set(db.collection('groups').doc(groupId), {
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    status: memberUids.length >= 4 ? 'full' : 'open',
    capacity: 4,
    memberCount: memberUids.length,
    members: memberUids,
    openSeats: 4 - memberUids.length,
    lastFilledAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // Add all members
  for (let i = 0; i < memberUids.length; i++) {
    const uid = memberUids[i];
    const handle = handles[i];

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
  }

  // Welcome message
  const messageId = db.collection('groups').doc(groupId).collection('messages').doc().id;
  transaction.set(db.collection('groups').doc(groupId).collection('messages').doc(messageId), {
    senderUid: 'system',
    senderHandle: 'System',
    text: 'Welcome to your support group! More members will join soon.',
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    type: 'system'
  });

  return { success: true, groupId, handle: handles[0] };
}
