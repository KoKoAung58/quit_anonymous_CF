# Client-Side Report System Implementation Guide

## Overview

This guide provides step-by-step instructions for integrating the reporting and moderation system into your client application. The system uses Firebase Cloud Functions for server-side processing and provides real-time notifications to users.

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Report Submission](#report-submission)
3. [Moderation Event Listener](#moderation-event-listener)
4. [Handling Restrictions](#handling-restrictions)
5. [UI Components](#ui-components)
6. [Complete Examples](#complete-examples)
7. [Error Handling](#error-handling)
8. [Testing](#testing)

---

## Prerequisites

### Required Firebase Setup

```bash
npm install firebase
# or
yarn add firebase
```

### Firebase Initialization

```typescript
import { initializeApp } from 'firebase/app';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getFirestore, collection, query, where, onSnapshot } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';

const firebaseConfig = {
  // Your Firebase config
};

const app = initializeApp(firebaseConfig);
const functions = getFunctions(app);
const db = getFirestore(app);
const auth = getAuth(app);
```

---

## Report Submission

### Report Types and Reasons

```typescript
type ReportReason =
  | 'spam'              // Unwanted promotional content
  | 'harassment'        // Bullying, intimidation
  | 'threats'           // Violent threats
  | 'doxxing'           // Sharing private info
  | 'minors'            // Inappropriate content involving minors
  | 'self_harm'         // Content promoting self-harm
  | 'hate_speech'       // Hateful content
  | 'scam'              // Fraudulent activity
  | 'off_topic'         // Unrelated content
  | 'other';            // Other violations

interface CreateReportInput {
  targetUserId: string;   // UID of the user being reported
  groupId: string;        // Group where the violation occurred
  messageId?: string;     // (Optional) Specific message ID
  reason: ReportReason;   // Violation category
  details?: string;       // (Optional) Additional context (max 500 chars)
}

interface CreateReportOutput {
  success: boolean;
  reportId: string;
}
```

### Submitting a Report

```typescript
async function submitReport(
  targetUserId: string,
  groupId: string,
  reason: ReportReason,
  messageId?: string,
  details?: string
): Promise<boolean> {
  try {
    const createReport = httpsCallable<CreateReportInput, CreateReportOutput>(
      functions,
      'createReport'
    );

    const result = await createReport({
      targetUserId,
      groupId,
      messageId,
      reason,
      details,
    });

    if (result.data.success) {
      console.log('Report submitted:', result.data.reportId);
      return true;
    }

    return false;
  } catch (error: any) {
    console.error('Failed to submit report:', error);

    // Handle specific error cases
    if (error.code === 'functions/unauthenticated') {
      alert('You must be signed in to submit reports');
    } else if (error.code === 'functions/invalid-argument') {
      alert('Invalid report data');
    } else if (error.code === 'functions/already-exists') {
      alert('You have already reported this user in the last 24 hours');
    } else if (error.code === 'functions/permission-denied') {
      alert('You do not have permission to report this user');
    } else {
      alert('Failed to submit report. Please try again.');
    }

    return false;
  }
}
```

### Example Usage - Report a Message

```typescript
// In your chat UI, when user clicks "Report Message"
const handleReportMessage = async (
  messageId: string,
  senderUid: string,
  groupId: string
) => {
  const reason = await showReasonPicker(); // Your UI to select reason
  const details = await showDetailsInput(); // Optional details input

  const success = await submitReport(
    senderUid,
    groupId,
    reason,
    messageId,
    details
  );

  if (success) {
    showToast('Report submitted successfully');
  }
};
```

### Example Usage - Report a User (General Behavior)

```typescript
// In user profile or group member list
const handleReportUser = async (
  targetUserId: string,
  groupId: string
) => {
  const reason = await showReasonPicker();
  const details = await showDetailsInput();

  // No messageId - reporting general behavior
  const success = await submitReport(
    targetUserId,
    groupId,
    reason,
    undefined, // No specific message
    details
  );

  if (success) {
    showToast('Report submitted successfully');
  }
};
```

---

## Moderation Event Listener

### Moderation Event Types

```typescript
interface ModerationEvent {
  eventId: string;
  type: 'warning' | 'restriction' | 'restriction_lifted';
  createdAt: Timestamp;
  seen: boolean;               // Initially false

  // Event details
  strikeLevel?: number;        // 1 (warning), 2 (7d), 3 (30d), 4 (365d)
  restrictedUntil?: Timestamp; // When restriction expires
  message: string;             // User-facing notification
  reason: string;              // Why action was taken

  // Linked data
  warningId?: string;
  reportScore?: number;
}
```

### Setting Up the Listener

```typescript
function setupModerationListener(userId: string) {
  const moderationEventsRef = collection(
    db,
    'users',
    userId,
    'moderationEvents'
  );

  const q = query(
    moderationEventsRef,
    where('seen', '==', false)
  );

  const unsubscribe = onSnapshot(q, (snapshot) => {
    snapshot.docChanges().forEach((change) => {
      if (change.type === 'added') {
        const event = change.doc.data() as ModerationEvent;
        handleModerationEvent(event, change.doc.id);
      }
    });
  });

  return unsubscribe; // Call this to stop listening
}
```

### Handling Moderation Events

```typescript
async function handleModerationEvent(
  event: ModerationEvent,
  docId: string
) {
  // Show notification to user
  showModerationNotification(event);

  // Mark as seen after user acknowledges
  await markEventAsSeen(docId);
}

async function markEventAsSeen(eventId: string) {
  const userId = auth.currentUser?.uid;
  if (!userId) return;

  try {
    const eventRef = doc(
      db,
      'users',
      userId,
      'moderationEvents',
      eventId
    );

    await updateDoc(eventRef, {
      seen: true,
    });
  } catch (error) {
    console.error('Failed to mark event as seen:', error);
  }
}
```

### Showing Notifications to User

```typescript
function showModerationNotification(event: ModerationEvent) {
  const notification = {
    title: getNotificationTitle(event.type),
    message: event.message,
    severity: getNotificationSeverity(event.strikeLevel),
  };

  // Use your UI framework's notification/modal system
  if (event.type === 'restriction') {
    showModal({
      title: notification.title,
      message: notification.message,
      icon: '⚠️',
      buttons: [
        {
          label: 'Understood',
          onClick: () => {
            // User acknowledged
          },
        },
      ],
    });
  } else if (event.type === 'warning') {
    showAlert({
      title: notification.title,
      message: notification.message,
      icon: '⚠️',
    });
  } else if (event.type === 'restriction_lifted') {
    showToast({
      message: notification.message,
      icon: '✅',
    });
  }
}

function getNotificationTitle(type: string): string {
  switch (type) {
    case 'warning':
      return 'Community Guidelines Warning';
    case 'restriction':
      return 'Account Restricted';
    case 'restriction_lifted':
      return 'Restriction Lifted';
    default:
      return 'Moderation Notice';
  }
}

function getNotificationSeverity(strikeLevel?: number): 'low' | 'medium' | 'high' {
  if (!strikeLevel) return 'low';
  if (strikeLevel <= 1) return 'low';
  if (strikeLevel <= 2) return 'medium';
  return 'high';
}
```

---

## Handling Restrictions

### Check User Restriction Status

Users have a `restrictedUntil` field on their user document. Check this before allowing them to join groups or send messages.

```typescript
import { doc, getDoc } from 'firebase/firestore';

async function checkUserRestriction(userId: string): Promise<{
  isRestricted: boolean;
  restrictedUntil?: Date;
  message?: string;
}> {
  try {
    const userRef = doc(db, 'users', userId);
    const userDoc = await getDoc(userRef);

    if (!userDoc.exists()) {
      return { isRestricted: false };
    }

    const userData = userDoc.data();
    const restrictedUntil = userData.restrictedUntil?.toDate();

    if (!restrictedUntil) {
      return { isRestricted: false };
    }

    const now = new Date();
    if (now < restrictedUntil) {
      return {
        isRestricted: true,
        restrictedUntil,
        message: `Your account is restricted until ${restrictedUntil.toLocaleString()}`,
      };
    }

    // Restriction expired (server will clean up)
    return { isRestricted: false };
  } catch (error) {
    console.error('Failed to check restriction status:', error);
    return { isRestricted: false };
  }
}
```

### Prevent Restricted Users from Actions

```typescript
async function handleJoinGroup() {
  const userId = auth.currentUser?.uid;
  if (!userId) return;

  // Check restriction before allowing action
  const restrictionStatus = await checkUserRestriction(userId);

  if (restrictionStatus.isRestricted) {
    showAlert({
      title: 'Account Restricted',
      message: restrictionStatus.message || 'You cannot join groups while restricted',
      icon: '⚠️',
    });
    return;
  }

  // Proceed with joining group
  try {
    const joinOrCreateGroup = httpsCallable(functions, 'joinOrCreateGroup');
    const result = await joinOrCreateGroup();
    // Handle success
  } catch (error: any) {
    if (error.code === 'functions/failed-precondition') {
      // Server-side restriction check
      showAlert({
        title: 'Cannot Join Group',
        message: error.message,
      });
    }
  }
}
```

---

## UI Components

### Report Button Component (React Example)

```tsx
import React, { useState } from 'react';

interface ReportButtonProps {
  targetUserId: string;
  groupId: string;
  messageId?: string;
  onReportSubmitted?: () => void;
}

const ReportButton: React.FC<ReportButtonProps> = ({
  targetUserId,
  groupId,
  messageId,
  onReportSubmitted,
}) => {
  const [showModal, setShowModal] = useState(false);
  const [reason, setReason] = useState<ReportReason>('harassment');
  const [details, setDetails] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    setIsSubmitting(true);

    const success = await submitReport(
      targetUserId,
      groupId,
      reason,
      messageId,
      details
    );

    setIsSubmitting(false);
    setShowModal(false);

    if (success) {
      onReportSubmitted?.();
    }
  };

  return (
    <>
      <button onClick={() => setShowModal(true)}>
        Report
      </button>

      {showModal && (
        <div className="modal">
          <h2>Report {messageId ? 'Message' : 'User'}</h2>

          <label>
            Reason:
            <select value={reason} onChange={(e) => setReason(e.target.value as ReportReason)}>
              <option value="harassment">Harassment</option>
              <option value="threats">Threats</option>
              <option value="hate_speech">Hate Speech</option>
              <option value="spam">Spam</option>
              <option value="doxxing">Doxxing</option>
              <option value="minors">Inappropriate (Minors)</option>
              <option value="self_harm">Self-Harm</option>
              <option value="scam">Scam</option>
              <option value="off_topic">Off Topic</option>
              <option value="other">Other</option>
            </select>
          </label>

          <label>
            Additional Details (optional):
            <textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={500}
              placeholder="Provide additional context..."
            />
          </label>

          <div className="buttons">
            <button onClick={() => setShowModal(false)}>Cancel</button>
            <button onClick={handleSubmit} disabled={isSubmitting}>
              {isSubmitting ? 'Submitting...' : 'Submit Report'}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
```

### Moderation Event Banner (React Example)

```tsx
import React, { useEffect, useState } from 'react';
import { useAuth } from './auth'; // Your auth context

const ModerationEventBanner: React.FC = () => {
  const { user } = useAuth();
  const [event, setEvent] = useState<ModerationEvent | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;

    const unsubscribe = setupModerationListener(user.uid);

    const moderationEventsRef = collection(
      db,
      'users',
      user.uid,
      'moderationEvents'
    );

    const q = query(moderationEventsRef, where('seen', '==', false));

    const unsub = onSnapshot(q, (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === 'added') {
          const eventData = change.doc.data() as ModerationEvent;
          setEvent(eventData);
          setEventId(change.doc.id);
        }
      });
    });

    return () => {
      unsubscribe();
      unsub();
    };
  }, [user]);

  const handleDismiss = async () => {
    if (eventId) {
      await markEventAsSeen(eventId);
      setEvent(null);
      setEventId(null);
    }
  };

  if (!event) return null;

  return (
    <div className={`banner banner-${event.type}`}>
      <div className="banner-content">
        <h3>{getNotificationTitle(event.type)}</h3>
        <p>{event.message}</p>
        {event.restrictedUntil && (
          <p>Expires: {event.restrictedUntil.toDate().toLocaleString()}</p>
        )}
      </div>
      <button onClick={handleDismiss}>Dismiss</button>
    </div>
  );
};
```

---

## Complete Examples

### Example 1: Chat Message with Report Button

```tsx
interface ChatMessageProps {
  message: {
    id: string;
    text: string;
    senderUid: string;
    senderHandle: string;
    createdAt: Date;
  };
  groupId: string;
  currentUserId: string;
}

const ChatMessage: React.FC<ChatMessageProps> = ({
  message,
  groupId,
  currentUserId,
}) => {
  const canReport = message.senderUid !== currentUserId;

  return (
    <div className="message">
      <div className="message-header">
        <span className="handle">{message.senderHandle}</span>
        <span className="time">{message.createdAt.toLocaleTimeString()}</span>
      </div>

      <div className="message-text">{message.text}</div>

      {canReport && (
        <div className="message-actions">
          <ReportButton
            targetUserId={message.senderUid}
            groupId={groupId}
            messageId={message.id}
            onReportSubmitted={() => {
              console.log('Report submitted for message:', message.id);
            }}
          />
        </div>
      )}
    </div>
  );
};
```

### Example 2: App Initialization with Listener

```tsx
function App() {
  const { user } = useAuth();

  useEffect(() => {
    if (!user) return;

    // Set up moderation event listener on app start
    const unsubscribe = setupModerationListener(user.uid);

    return () => {
      unsubscribe();
    };
  }, [user]);

  return (
    <div className="app">
      <ModerationEventBanner />
      {/* Rest of your app */}
    </div>
  );
}
```

### Example 3: Pre-flight Restriction Check

```tsx
const JoinGroupButton: React.FC = () => {
  const { user } = useAuth();
  const [isLoading, setIsLoading] = useState(false);

  const handleJoinGroup = async () => {
    if (!user) return;

    setIsLoading(true);

    // Check restriction status before calling function
    const restrictionStatus = await checkUserRestriction(user.uid);

    if (restrictionStatus.isRestricted) {
      alert(restrictionStatus.message);
      setIsLoading(false);
      return;
    }

    try {
      const joinOrCreateGroup = httpsCallable(functions, 'joinOrCreateGroup');
      const result = await joinOrCreateGroup();
      console.log('Joined group:', result.data);
    } catch (error: any) {
      if (error.code === 'functions/failed-precondition') {
        // User is restricted (server-side check)
        alert(error.message);
      } else {
        alert('Failed to join group');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <button onClick={handleJoinGroup} disabled={isLoading}>
      {isLoading ? 'Joining...' : 'Join Group'}
    </button>
  );
};
```

---

## Error Handling

### Common Error Codes

| Error Code | Meaning | User Message |
|------------|---------|--------------|
| `unauthenticated` | User not signed in | "You must be signed in to report" |
| `invalid-argument` | Missing/invalid data | "Invalid report data" |
| `already-exists` | Duplicate report (24h) | "You already reported this user recently" |
| `permission-denied` | Not in same group | "You can only report users in your group" |
| `not-found` | Message doesn't exist | "Message not found" |
| `failed-precondition` | User is restricted | Display error message from server |
| `internal` | Server error | "Something went wrong. Try again later" |

### Error Handler Function

```typescript
function handleReportError(error: any): string {
  const errorMessages: Record<string, string> = {
    'functions/unauthenticated': 'You must be signed in to submit reports',
    'functions/invalid-argument': 'Invalid report data',
    'functions/already-exists': 'You have already reported this user in the last 24 hours',
    'functions/permission-denied': 'You do not have permission to report this user',
    'functions/not-found': 'The reported content was not found',
    'functions/failed-precondition': error.message || 'Cannot complete this action',
    'functions/internal': 'Something went wrong. Please try again later',
  };

  return errorMessages[error.code] || 'Failed to submit report';
}

// Usage
try {
  await submitReport(...);
} catch (error: any) {
  const message = handleReportError(error);
  showAlert(message);
}
```

---

## Testing

### Test Scenarios

#### 1. Submit a Report

```typescript
// Test submitting a message report
await submitReport(
  'targetUserUid',
  'groupId',
  'harassment',
  'messageId',
  'This user was harassing me'
);
```

#### 2. Test Duplicate Report Prevention

```typescript
// Submit first report
await submitReport('userA', 'group1', 'spam');

// Try to submit again immediately (should fail)
await submitReport('userA', 'group1', 'spam');
// Expected: "already-exists" error
```

#### 3. Test Moderation Event Listener

```typescript
// Set up listener
const unsubscribe = setupModerationListener(userId);

// Trigger a warning (via another account reporting)
// Should see console logs and notification appear

// Clean up
unsubscribe();
```

#### 4. Test Restriction Enforcement

```typescript
// Get restricted (via multiple reports)
// Try to join group
const result = await checkUserRestriction(userId);
console.log('Restriction status:', result);
// Expected: { isRestricted: true, restrictedUntil: Date, message: "..." }
```

### Mock Data for Local Testing

```typescript
// Mock moderation event
const mockEvent: ModerationEvent = {
  eventId: 'test-event-1',
  type: 'warning',
  createdAt: Timestamp.now(),
  seen: false,
  strikeLevel: 1,
  message: 'You received a warning for violating community guidelines.',
  reason: 'Harassment',
  warningId: 'warning-123',
  reportScore: 3.5,
};

// Manually add to Firestore for testing
await setDoc(
  doc(db, 'users', userId, 'moderationEvents', mockEvent.eventId),
  mockEvent
);
```

---

## Summary Checklist

- [ ] Install Firebase SDK
- [ ] Set up Firebase initialization
- [ ] Implement `submitReport()` function
- [ ] Implement `setupModerationListener()` function
- [ ] Create UI for report submission (buttons, modal)
- [ ] Create UI for moderation notifications (banner, modal)
- [ ] Implement `checkUserRestriction()` function
- [ ] Add restriction checks before group actions
- [ ] Handle all error cases with user-friendly messages
- [ ] Test report submission flow
- [ ] Test moderation event notifications
- [ ] Test restriction enforcement

---

## Additional Resources

### Firestore Security Rules

Your Firestore security rules enforce the following:

- Users can only read their own `moderationEvents`
- Users can only update the `seen` field (to `true`)
- Users can create reports where they are the reporter
- Users can read their own submitted reports
- No direct writes to `users`, `userModeration`, or `warnings` collections

### Rate Limiting

The system has built-in protections:

- **Duplicate reports**: Can't report same user twice in 24 hours
- **Report validation**: Both users must be in the same group
- **Self-reporting**: Cannot report yourself

### Strike Levels

| Level | Description | Restriction |
|-------|-------------|-------------|
| 0 | Clean account | None |
| 1 | First warning | None (warning only) |
| 2 | Second strike | 7-day restriction |
| 3 | Third strike | 30-day restriction |
| 4 | Final strike | 365-day restriction |

### Score Thresholds

| Score | Action | Cooldown |
|-------|--------|----------|
| 3 | First warning | 7 days |
| 6 | 7-day restriction | 24 hours |
| 10 | 30-day restriction | 24 hours |
| 20 | 365-day restriction | 24 hours |

---

## Support

For questions or issues with the reporting system:

1. Check Cloud Functions logs: `firebase functions:log`
2. Check Firestore security rules are deployed
3. Verify user has proper authentication
4. Ensure all required fields are provided

Good luck with your implementation! 🚀
