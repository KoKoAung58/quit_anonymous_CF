# Client Integration Guide

## Overview

This Firebase project uses a **server-authoritative architecture** where critical operations are handled exclusively by Cloud Functions using the Firebase Admin SDK. The Firestore security rules are intentionally restrictive to enforce this pattern.

## Why Permission Denied Errors Occur

If your client app (web/mobile) is experiencing "permission denied" errors when accessing Firestore, it's because:

1. **The security rules block most direct client writes** - This is intentional
2. **You're trying to write directly to Firestore** - Use Cloud Functions instead
3. **Cloud Functions use Admin SDK** - They bypass all security rules

## Architecture Pattern

```
Client App
    ↓
    ↓ (Call Cloud Functions via httpsCallable)
    ↓
Cloud Functions (Admin SDK)
    ↓
    ↓ (Bypasses security rules)
    ↓
Firestore Database
```

## Available Cloud Functions

### 1. `joinOrCreateGroup`

**Purpose:** Join an existing open group or create a new one

**Type:** HTTPS Callable Function

**Authentication:** Required

**When to use:**
- User wants to join a support group
- User is not currently in a group
- User's cooldown period has expired

**Client Code Example:**
```javascript
import { getFunctions, httpsCallable } from 'firebase/functions';

const functions = getFunctions();
const joinOrCreateGroup = httpsCallable(functions, 'joinOrCreateGroup');

async function handleJoinGroup() {
  try {
    const result = await joinOrCreateGroup();

    if (result.data.alreadyInGroup) {
      console.log('Already in group:', result.data.groupId);
    } else if (result.data.queued) {
      console.log('Added to seeking pool, waiting for match');
    } else {
      console.log('Joined group:', result.data.groupId);
      console.log('Your handle:', result.data.handle);
    }
  } catch (error) {
    if (error.code === 'failed-precondition') {
      console.error('Cooldown active:', error.message);
    } else if (error.code === 'unauthenticated') {
      console.error('User not signed in');
    } else {
      console.error('Failed to join group:', error);
    }
  }
}
```

**Response:**
```typescript
{
  success: boolean;
  groupId?: string;
  handle?: string;
  alreadyInGroup?: boolean;
  queued?: boolean;
}
```

---

### 2. `switchGroup`

**Purpose:** Leave current group and join a new one

**Type:** HTTPS Callable Function

**Authentication:** Required

**When to use:**
- User wants to switch to a different support group
- User is currently in a group
- User's cooldown period has expired

**Client Code Example:**
```javascript
import { getFunctions, httpsCallable } from 'firebase/functions';

const functions = getFunctions();
const switchGroup = httpsCallable(functions, 'switchGroup');

async function handleSwitchGroup() {
  try {
    const result = await switchGroup();
    console.log(result.data.message); // "Left current group. Finding new group..."
  } catch (error) {
    if (error.code === 'failed-precondition') {
      if (error.message.includes('Not currently in a group')) {
        console.error('User is not in a group');
      } else {
        console.error('Cooldown active:', error.message);
      }
    } else if (error.code === 'unauthenticated') {
      console.error('User not signed in');
    } else {
      console.error('Failed to switch group:', error);
    }
  }
}
```

**Response:**
```typescript
{
  success: boolean;
  message: string;
}
```

**Note:** After calling `switchGroup`, the user is added to the seeking pool with a 90-day cooldown before they can switch again.

---

### 3. `autoFillOpenGroups` (Automatic)

**Purpose:** Automatically matches seekers when someone joins the seeking pool

**Type:** Firestore Trigger (onCreate: `seeking/{uid}`)

**Authentication:** Not required (server-side trigger)

**Client Action:** None required - this runs automatically when a user is added to the seeking pool

---

### 4. `cleanupInactiveMembers` (Automatic)

**Purpose:** Removes inactive members from groups (inactive > 14 days)

**Type:** Scheduled Function (runs daily at 3 AM UTC)

**Authentication:** Not required (server-side cron job)

**Client Action:** None required - this runs automatically on schedule

---

## What Client CAN Do Directly

These Firestore operations are allowed by security rules:

### ✅ Reading Data

```javascript
import { getFirestore, doc, getDoc, collection, query, where, onSnapshot } from 'firebase/firestore';

const db = getFirestore();

// Read own user document
const userDoc = await getDoc(doc(db, 'users', currentUser.uid));

// Read group data (if user is a member)
const groupDoc = await getDoc(doc(db, 'groups', groupId));

// Listen to group messages (if user is a member)
const messagesRef = collection(db, 'groups', groupId, 'messages');
const unsubscribe = onSnapshot(messagesRef, (snapshot) => {
  const messages = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  // Handle messages
});
```

### ✅ Updating User Preferences and Activity

```javascript
import { updateDoc, doc, serverTimestamp } from 'firebase/firestore';

// Update last active timestamp (allowed)
await updateDoc(doc(db, 'users', currentUser.uid), {
  lastActiveAt: serverTimestamp()
});

// Update user preferences (allowed)
await updateDoc(doc(db, 'users', currentUser.uid), {
  prefs: {
    notifications: true,
    theme: 'dark'
  }
});
```

### ✅ Sending Messages in Groups

```javascript
import { addDoc, collection, serverTimestamp } from 'firebase/firestore';

// Send a text message (if user is a member)
await addDoc(collection(db, 'groups', groupId, 'messages'), {
  senderUid: currentUser.uid,
  senderHandle: userHandle,
  text: messageText,
  createdAt: serverTimestamp(),
  type: 'text'
});
```

### ✅ Managing Seeking Pool (Limited)

```javascript
import { setDoc, deleteDoc, doc, serverTimestamp } from 'firebase/firestore';

// Add self to seeking pool (allowed)
await setDoc(doc(db, 'seeking', currentUser.uid), {
  uid: currentUser.uid,
  seekingSince: serverTimestamp()
});

// Remove self from seeking pool (allowed)
await deleteDoc(doc(db, 'seeking', currentUser.uid));
```

**Note:** You can write to the seeking collection, but you **cannot read** from it (blocked by rules).

---

## What Client CANNOT Do Directly

These operations will fail with "permission denied" - use Cloud Functions instead:

### ❌ Modifying User Group Assignment

```javascript
// ❌ WRONG - Will fail with permission denied
await updateDoc(doc(db, 'users', uid), {
  activeGroupId: 'group123',
  status: 'in_group'
});

// ✅ CORRECT - Call Cloud Function
const joinGroup = httpsCallable(functions, 'joinOrCreateGroup');
await joinGroup();
```

### ❌ Creating or Modifying Groups

```javascript
// ❌ WRONG - Will fail with permission denied
await setDoc(doc(db, 'groups', groupId), {
  members: [uid1, uid2],
  memberCount: 2,
  status: 'open'
});

// ✅ CORRECT - Cloud Functions handle this automatically
```

### ❌ Adding/Removing Group Members

```javascript
// ❌ WRONG - Will fail with permission denied
await updateDoc(doc(db, 'groups', groupId), {
  members: arrayUnion(newUid)
});

// ✅ CORRECT - Use Cloud Functions
const joinGroup = httpsCallable(functions, 'joinOrCreateGroup');
await joinGroup();
```

### ❌ Creating User Documents

```javascript
// ❌ WRONG - Will fail with permission denied
await setDoc(doc(db, 'users', uid), {
  displayName: 'John Doe',
  status: 'active'
});

// ✅ CORRECT - User documents should be created server-side
// (e.g., via onCreate trigger when user signs up)
```

---

## Security Rules Summary

### Users Collection (`users/{uid}`)

**Client Permissions:**
- ✅ Read: Own document only
- ✅ Update: ONLY `lastActiveAt` and `prefs` fields
- ❌ Create/Delete: Blocked
- ❌ Update other fields: Blocked (`activeGroupId`, `status`, `nextGroupChangeAt`, etc.)

### Groups Collection (`groups/{groupId}`)

**Client Permissions:**
- ✅ Read: Only if user is in `members` array
- ❌ Write: Completely blocked (all writes must go through Cloud Functions)

### Groups/members Subcollection (`groups/{groupId}/members/{uid}`)

**Client Permissions:**
- ✅ Read: Only if user is a group member
- ❌ Write: Completely blocked

### Groups/messages Subcollection (`groups/{groupId}/messages/{messageId}`)

**Client Permissions:**
- ✅ Read: Only if user is a group member
- ✅ Create: Text messages only, as authenticated user
- ❌ Update/Delete: Blocked

### Seeking Collection (`seeking/{uid}`)

**Client Permissions:**
- ✅ Create: Own document only
- ✅ Delete: Own document only
- ❌ Read: Blocked (prevents users from seeing other seekers)
- ❌ Update: Blocked

---

## Common Integration Patterns

### Pattern 1: User Joins Support Group

```javascript
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getFirestore, doc, onSnapshot } from 'firebase/firestore';

const functions = getFunctions();
const db = getFirestore();

async function joinSupportGroup(userId) {
  try {
    // Call Cloud Function to join/create group
    const joinGroup = httpsCallable(functions, 'joinOrCreateGroup');
    const result = await joinGroup();

    if (result.data.queued) {
      // User is in seeking pool, show waiting message
      console.log('Looking for available group...');

      // Listen for when user gets assigned to a group
      const unsubscribe = onSnapshot(doc(db, 'users', userId), (doc) => {
        const userData = doc.data();
        if (userData?.activeGroupId) {
          console.log('Joined group:', userData.activeGroupId);
          // Navigate to group page
          unsubscribe();
        }
      });
    } else if (result.data.groupId) {
      // User joined a group immediately
      console.log('Joined group:', result.data.groupId);
      console.log('Your handle:', result.data.handle);
      // Navigate to group page
    }
  } catch (error) {
    console.error('Failed to join group:', error);
  }
}
```

### Pattern 2: Sending Messages and Updating Activity

```javascript
import { getFirestore, addDoc, updateDoc, collection, doc, serverTimestamp } from 'firebase/firestore';

const db = getFirestore();

async function sendMessage(groupId, userId, handle, messageText) {
  try {
    // Send message (allowed by rules)
    await addDoc(collection(db, 'groups', groupId, 'messages'), {
      senderUid: userId,
      senderHandle: handle,
      text: messageText,
      createdAt: serverTimestamp(),
      type: 'text'
    });

    // Update user activity timestamp (allowed)
    await updateDoc(doc(db, 'users', userId), {
      lastActiveAt: serverTimestamp()
    });
  } catch (error) {
    console.error('Failed to send message:', error);
  }
}
```

### Pattern 3: Switching Groups

```javascript
import { getFunctions, httpsCallable } from 'firebase/functions';

const functions = getFunctions();

async function switchToNewGroup() {
  try {
    const switchGroup = httpsCallable(functions, 'switchGroup');
    await switchGroup();

    console.log('Left current group. Joining new group...');

    // Now call joinOrCreateGroup to join a new one
    const joinGroup = httpsCallable(functions, 'joinOrCreateGroup');
    const result = await joinGroup();

    if (result.data.groupId) {
      console.log('Joined new group:', result.data.groupId);
    } else if (result.data.queued) {
      console.log('Waiting for available group...');
    }
  } catch (error) {
    if (error.code === 'failed-precondition') {
      console.error('Cannot switch groups:', error.message);
      // Show cooldown message to user
    } else {
      console.error('Failed to switch group:', error);
    }
  }
}
```

---

## Error Handling Best Practices

### Handle Common Error Codes

```javascript
async function callCloudFunction(functionName, data = {}) {
  const functions = getFunctions();
  const cloudFunction = httpsCallable(functions, functionName);

  try {
    const result = await cloudFunction(data);
    return result.data;
  } catch (error) {
    switch (error.code) {
      case 'unauthenticated':
        console.error('User must be signed in');
        // Redirect to login
        break;

      case 'failed-precondition':
        console.error('Precondition failed:', error.message);
        // Show user-friendly message (e.g., cooldown, already in group)
        break;

      case 'permission-denied':
        console.error('Permission denied:', error.message);
        // This shouldn't happen with Cloud Functions, log for debugging
        break;

      case 'internal':
        console.error('Server error:', error.message);
        // Show generic error message to user
        break;

      case 'unavailable':
        console.error('Service temporarily unavailable');
        // Show retry message
        break;

      default:
        console.error('Unknown error:', error);
        break;
    }
    throw error;
  }
}
```

---

## Deployment

After updating this codebase, deploy Cloud Functions and Firestore indexes:

```bash
# Build TypeScript
cd functions
npm run build
cd ..

# Deploy everything
firebase deploy

# Or deploy selectively
firebase deploy --only functions
firebase deploy --only firestore:indexes
firebase deploy --only firestore:rules
```

---

## Troubleshooting

### Issue: "Permission denied" when accessing Firestore

**Cause:** Client trying to write to protected fields/collections

**Solution:** Use Cloud Functions for group management operations

### Issue: "Missing composite index" errors

**Cause:** Firestore indexes not deployed

**Solution:** Deploy indexes:
```bash
firebase deploy --only firestore:indexes
```

### Issue: "Cooldown active" error

**Cause:** User trying to switch groups within 90-day cooldown period

**Solution:** Show cooldown expiration date to user (from `nextGroupChangeAt` field)

### Issue: Cloud Function times out

**Cause:** Missing indexes or large transaction

**Solution:**
1. Ensure all composite indexes are deployed
2. Check Cloud Functions logs for details
3. Increase function timeout if needed (in `functions/src/index.ts`)

---

## Summary

**Key Takeaways:**
1. **Use Cloud Functions** for all group management operations (join, create, switch)
2. **Direct Firestore access** is limited to reads and non-critical updates
3. **Security rules are intentional** - they enforce server-authoritative pattern
4. **Admin SDK in Cloud Functions** bypasses all security rules (this is correct behavior)

For questions or issues, check the Cloud Functions logs:
```bash
firebase functions:log
```
