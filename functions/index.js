import { getApps, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
const RECENT_AUTH_MS = 5 * 60 * 1000

if (getApps().length === 0) {
  initializeApp()
}

const auth = getAuth()
const db = getFirestore()

function requireAuthenticatedUser(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in to manage account deletion.')
  }
  return request.auth
}

function requireRecentAuthentication(authContext) {
  const authTime = Number(authContext.token.auth_time) * 1000
  if (!Number.isFinite(authTime) || Date.now() - authTime > RECENT_AUTH_MS) {
    throw new HttpsError('failed-precondition', 'Sign in again before scheduling account deletion.')
  }
}

export const requestAccountDeletion = onCall(async (request) => {
  const authContext = requireAuthenticatedUser(request)
  requireRecentAuthentication(authContext)

  const userRef = db.collection('users').doc(authContext.uid)
  const existing = await userRef.get()
  const existingSchedule = existing.data()?.deletionScheduledAt
  if (existingSchedule instanceof Timestamp) {
    return { deletionScheduledAt: existingSchedule.toMillis() }
  }

  const requestedAt = Timestamp.now()
  const scheduledAt = Timestamp.fromMillis(requestedAt.toMillis() + SEVEN_DAYS_MS)
  await userRef.set({
    deletionRequestedAt: requestedAt,
    deletionScheduledAt: scheduledAt,
  }, { merge: true })

  return { deletionScheduledAt: scheduledAt.toMillis() }
})

export const cancelAccountDeletion = onCall(async (request) => {
  const authContext = requireAuthenticatedUser(request)
  const userRef = db.collection('users').doc(authContext.uid)
  await userRef.set({
    deletionRequestedAt: FieldValue.delete(),
    deletionScheduledAt: FieldValue.delete(),
  }, { merge: true })

  return { cancelled: true }
})

export const processExpiredAccountDeletions = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'UTC', timeoutSeconds: 540 },
  async () => {
    const now = Timestamp.now()
    const expiredUsers = await db.collection('users')
      .where('deletionScheduledAt', '<=', now)
      .limit(100)
      .get()

    for (const userDocument of expiredUsers.docs) {
      const { deletionRequestedAt, deletionScheduledAt } = userDocument.data()
      if (!(deletionRequestedAt instanceof Timestamp)
        || !(deletionScheduledAt instanceof Timestamp)
        || now.toMillis() - deletionRequestedAt.toMillis() < SEVEN_DAYS_MS) {
        logger.warn('Skipping an invalid or premature account deletion request.', {
          uid: userDocument.id,
        })
        continue
      }

      try {
        await auth.deleteUser(userDocument.id)
      } catch (error) {
        if (error.code !== 'auth/user-not-found') {
          throw error
        }
      }

      await db.recursiveDelete(userDocument.ref)
      logger.info('Deleted an account after its grace period.', { uid: userDocument.id })
    }
  },
)
