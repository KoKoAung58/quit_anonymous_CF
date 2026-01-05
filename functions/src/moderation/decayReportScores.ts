import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';

/**
 * Scheduled function: decay report scores (30-day rolling window)
 *
 * Schedule: Daily at 2 AM UTC
 *
 * This function:
 * 1. Queries users with reportScore > 0
 * 2. For each user, calculates score from reports in last 30 days
 * 3. Updates reportScore and reportCount30d
 * 4. Reduces strikeLevel if score drops below thresholds
 * 5. Uses batch writes for efficiency
 */
export const decayReportScores = onSchedule(
  {
    schedule: '0 2 * * *', // 2 AM UTC daily
    timeZone: 'UTC',
    timeoutSeconds: 540, // 9 minutes
    memory: '512MiB',
  },
  async (event) => {
    const db = admin.firestore();
    const now = admin.firestore.Timestamp.now();
    const thirtyDaysAgo = admin.firestore.Timestamp.fromMillis(
      now.toMillis() - (30 * 24 * 60 * 60 * 1000)
    );

    console.log('Starting report score decay process...');
    const startTime = Date.now();

    try {
      // Query users with reportScore > 0
      const usersSnapshot = await db
        .collection('users')
        .where('reportScore', '>', 0)
        .get();

      console.log(`Found ${usersSnapshot.size} users with active report scores`);

      let decayedCount = 0;
      let unchangedCount = 0;
      let batch = db.batch();
      let operationCount = 0;

      for (const userDoc of usersSnapshot.docs) {
        const uid = userDoc.id;
        const currentData = userDoc.data();
        const currentScore = currentData.reportScore || 0;
        const currentStrikeLevel = currentData.strikeLevel || 0;

        // Get reports for this user from last 30 days (only successful ones)
        const recentReportsSnapshot = await db
          .collection('reports')
          .where('targetUserId', '==', uid)
          .where('createdAt', '>', thirtyDaysAgo)
          .where('status', '==', 'auto_actioned')
          .get();

        // Calculate new score from recent reports
        let newScore = 0;
        for (const reportDoc of recentReportsSnapshot.docs) {
          const weight = reportDoc.data().weight || 0;
          newScore += weight;
        }

        const newCount = recentReportsSnapshot.size;

        // Only update if score has changed
        if (newScore !== currentScore) {
          // Determine new strike level based on score
          let newStrikeLevel = currentStrikeLevel;

          if (newScore < 3 && currentStrikeLevel > 0) {
            newStrikeLevel = 0; // Reset to no strikes
          } else if (newScore < 6 && currentStrikeLevel > 1) {
            newStrikeLevel = 1; // Reduce to warning only
          } else if (newScore < 10 && currentStrikeLevel > 2) {
            newStrikeLevel = 2; // Reduce to 7-day restriction level
          }
          // Note: strikeLevel 3 and 4 are only reduced if score drops below 3

          batch.update(db.collection('users').doc(uid), {
            reportScore: newScore,
            reportCount30d: newCount,
            strikeLevel: newStrikeLevel,
          });

          console.log(`Decayed score for user ${uid}:`, {
            oldScore: currentScore,
            newScore,
            oldStrikeLevel: currentStrikeLevel,
            newStrikeLevel,
            recentReportsCount: newCount,
          });

          decayedCount++;
          operationCount++;

          // Commit batch every 500 operations
          if (operationCount >= 500) {
            await batch.commit();
            console.log(`Committed batch of ${operationCount} updates`);
            batch = db.batch();
            operationCount = 0;
          }
        } else {
          unchangedCount++;
        }
      }

      // Commit remaining operations
      if (operationCount > 0) {
        await batch.commit();
        console.log(`Committed final batch of ${operationCount} updates`);
      }

      const duration = Date.now() - startTime;

      console.log('Decay process completed:', {
        totalUsers: usersSnapshot.size,
        decayedUsers: decayedCount,
        unchangedUsers: unchangedCount,
        durationMs: duration,
      });
    } catch (error) {
      console.error('Failed to decay report scores:', error);
      throw error;
    }
  }
);
