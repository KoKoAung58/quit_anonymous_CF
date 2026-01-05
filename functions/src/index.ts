import * as admin from 'firebase-admin';

// Initialize Firebase Admin
admin.initializeApp();

// Export matching functions
export { joinOrCreateGroup } from './matching/joinOrCreateGroup';
export { autoFillOpenGroups } from './matching/autoFillOpenGroups';
export { switchGroup } from './matching/switchGroup';

// Export maintenance functions
export { cleanupInactiveMembers } from './maintenance/cleanupInactiveMembers';

// Export moderation functions
export { createReport } from './moderation/createReport';
export { onReportCreated } from './moderation/onReportCreated';
export { decayReportScores } from './moderation/decayReportScores';
