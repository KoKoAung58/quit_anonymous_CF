import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { generateRandomHandle } from '../utils/randomHandle';

export const autoFillOpenGroups = onDocumentCreated('seeking/{uid}', async (event) => {
    const uid = event.params.uid;
    const db = admin.firestore();

    // Try to place this user in an open group
    try {
      await db.runTransaction(async (transaction) => {
        // Find open group
        const openGroupsSnapshot = await transaction.get(
          db.collection('groups')
            .where('status', '==', 'open')
            .where('memberCount', '<', 4)
            .orderBy('memberCount', 'asc')
            .orderBy('createdAt', 'asc')
            .limit(1)
        );

        if (!openGroupsSnapshot.empty) {
          const groupDoc = openGroupsSnapshot.docs[0];
          const groupData = groupDoc.data();
          await addUserToGroup(transaction, uid, groupDoc.id, groupData);
        }
        // If no open group, try to pair with another seeker
        else {
          const seekersSnapshot = await transaction.get(
            db.collection('seeking')
              .where('uid', '!=', uid)
              .orderBy('uid')
              .orderBy('seekingSince', 'asc')
              .limit(1)
          );

          if (!seekersSnapshot.empty) {
            const otherUid = seekersSnapshot.docs[0].id;
            await createNewGroup(transaction, [uid, otherUid]);
          }
        }
      });
    } catch (error) {
      console.error('Error auto-filling group:', error);
    }
  });

// Helper functions (same as joinOrCreateGroup)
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

async function createNewGroup(transaction: FirebaseFirestore.Transaction, memberUids: string[]) {
  const db = admin.firestore();
  const groupId = db.collection('groups').doc().id;
  const handles = memberUids.map(() => generateRandomHandle());

  transaction.set(db.collection('groups').doc(groupId), {
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    status: memberUids.length >= 4 ? 'full' : 'open',
    capacity: 4,
    memberCount: memberUids.length,
    members: memberUids,
    openSeats: 4 - memberUids.length,
    lastFilledAt: admin.firestore.FieldValue.serverTimestamp()
  });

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

  const messageId = db.collection('groups').doc(groupId).collection('messages').doc().id;
  transaction.set(db.collection('groups').doc(groupId).collection('messages').doc(messageId), {
    senderUid: 'system',
    senderHandle: 'System',
    text: 'Welcome to your support group! More members will join soon.',
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    type: 'system'
  });
}
