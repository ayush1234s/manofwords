import { useRef, useState } from 'react'
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Copy,
  ImagePlus,
  KeyRound,
  LockKeyhole,
  Mail,
  Moon,
  ShieldAlert,
  Sun,
  UserRound,
} from 'lucide-react'
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  updateEmail,
  updatePassword,
} from 'firebase/auth'

function localDateKey(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function toJsDate(value) {
  if (value && typeof value.toDate === 'function') return value.toDate()
  if (typeof value === 'number') return new Date(value)
  if (typeof value === 'string') return new Date(value)
  return null
}

function accountError(error) {
  const messages = {
    'auth/email-already-in-use': 'That email address is already in use.',
    'auth/invalid-credential': 'The current password was not accepted.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/weak-password': 'Choose a password with at least 6 characters.',
    'auth/requires-recent-login': 'Please sign in again, then retry this change.',
    'functions/failed-precondition': 'Please sign in again before scheduling account deletion.',
    'functions/not-found': 'Account deletion is unavailable until the Firebase Functions backend is deployed.',
    'storage/unauthorized': 'Firebase Storage rules blocked the upload. Publish Storage rules that allow your account to upload to its own profilePhotos folder.',
    'storage/bucket-not-found': 'The Firebase Storage bucket was not found. Check that Storage is enabled and the configured bucket exists.',
    'storage/project-not-found': 'The Firebase Storage project was not found. Check the Firebase project and Storage bucket configuration.',
    'storage/unknown': 'Firebase Storage returned an unknown error. Check that Storage is enabled, its bucket exists, and Storage rules are published. Firestore rules do not control image uploads.',
  }
  return messages[error?.code] || error?.message || 'The change could not be completed.'
}

export function CalendarDetails({ date, status, entry, score, run, now }) {
  const currentDate = date === localDateKey()
  const recordedAt = toJsDate(entry?.recordedAt)

  return (
    <aside className="calendar-details-card">
      <div className="calendar-details-heading">
        <span className="detail-icon"><CalendarDays size={19} /></span>
        <span className="eyebrow">{currentDate ? 'TODAY AT A GLANCE' : 'SELECTED DAY'}</span>
      </div>
      <h2>{new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      })}</h2>
      <div className="detail-time">
        <Clock3 size={15} />
        <span>{now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
        <span className="detail-timezone">LOCAL TIME</span>
      </div>
      <div className="detail-divider" />
      <span className="detail-label">{currentDate ? 'TODAY’S CHECK-IN' : 'CHECK-IN'}</span>
      {status ? (
        <div className={`detail-status detail-status-${status}`}>
          <CheckCircle2 size={18} />
          <span>{status === 'controlled' ? 'I controlled the wrong activity' : 'I relapsed'}</span>
          <LockKeyhole className="detail-lock" size={15} />
        </div>
      ) : (
        <div className="detail-status detail-status-pending">
          <Clock3 size={18} />
          <span>{currentDate ? 'No option selected yet' : 'No check-in recorded'}</span>
        </div>
      )}
      <div className="detail-recorded">
        {recordedAt
          ? `Recorded at ${recordedAt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
          : status ? 'Recorded check-in' : currentDate ? 'Make today’s choice on Home' : 'No activity was recorded for this day'}
      </div>
      <div className="detail-streak">
        <div className="detail-streak-icon">M</div>
        <div><span className="detail-label">WORD STREAK</span><strong>{score}</strong></div>
        <span className="detail-current-run">{run} day{run === 1 ? '' : 's'} controlled</span>
      </div>
    </aside>
  )
}

export function ProfilePage({
  user,
  profile,
  permanentId,
  photoReview,
  approvedPhotoUrl,
  onSave,
  onSubmitPhoto,
  onSettings,
  onBack,
}) {
  const [dateOfBirth, setDateOfBirth] = useState(profile.dateOfBirth || '')
  const [gender, setGender] = useState(profile.gender || '')
  const [photoFile, setPhotoFile] = useState(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [photoMessage, setPhotoMessage] = useState('')
  const photoInput = useRef(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const imageReviewPending = photoReview?.status === 'pending'

  async function submitPhoto(event) {
    event.preventDefault()
    if (!photoFile) {
      setPhotoError('Choose an image to submit.')
      return
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(photoFile.type)) {
      setPhotoError('Choose a JPG, PNG, or WebP image.')
      return
    }
    if (photoFile.size > 5 * 1024 * 1024) {
      setPhotoError('Choose an image smaller than 5 MB.')
      return
    }

    setPhotoBusy(true)
    setPhotoError('')
    setPhotoMessage('')
    try {
      await onSubmitPhoto(photoFile)
      setPhotoFile(null)
      if (photoInput.current) photoInput.current.value = ''
      setPhotoMessage('Your image has been submitted for review.')
    } catch (submitError) {
      setPhotoError(accountError(submitError))
    } finally {
      setPhotoBusy(false)
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (dateOfBirth && dateOfBirth > localDateKey()) {
      setError('Date of birth cannot be in the future.')
      return
    }

    setSaving(true)
    setError('')
    setMessage('')
    try {
      const saved = await onSave({
        dateOfBirth,
        gender,
      })
      if (saved) setMessage('Your profile has been saved.')
    } catch (saveError) {
      setError(accountError(saveError))
    } finally {
      setSaving(false)
    }
  }

  async function copyId() {
    try {
      await navigator.clipboard.writeText(permanentId)
      setCopied(true)
    } catch (copyError) {
      setError(accountError(copyError))
    }
  }

  return (
    <main className="page-shell account-page">
      <button className="back-link" onClick={onBack} type="button"><ArrowLeft size={16} /> Back</button>
      <div className="account-page-heading">
        <span className="eyebrow">YOUR ACCOUNT</span>
        <h1>Your profile.</h1>
        <p>Your Google identity is protected. Update only the personal details you choose to share.</p>
      </div>

      <section className="account-card profile-card">
        <div className="profile-summary">
          <span className="profile-large-avatar">
            {approvedPhotoUrl
              ? <img src={approvedPhotoUrl} alt="" referrerPolicy="no-referrer" />
              : <UserRound size={27} />}
          </span>
          <div>
            <strong>Profile photo</strong>
            <span>{imageReviewPending ? 'New image awaiting admin review' : 'Only approved images are displayed'}</span>
          </div>
          <button className="button button-outline profile-settings-link" onClick={onSettings} type="button">
            Account settings
          </button>
        </div>

        <form className="profile-photo-form" onSubmit={submitPhoto}>
          <div className="profile-photo-heading">
            <span className="settings-icon"><ImagePlus size={18} /></span>
            <div>
              <strong>Change profile image</strong>
              <span>Upload a JPG, PNG, or WebP image up to 5 MB. It will appear after admin approval.</span>
            </div>
          </div>
          {photoReview?.status && (
            <p className={`photo-review-status photo-review-${photoReview.status}`} role="status">
              {photoReview.status === 'pending'
                ? 'Your latest image is waiting for review.'
                : photoReview.status === 'rejected'
                  ? 'Your last image was not approved. You can submit another.'
                  : 'Your latest image was approved.'}
            </p>
          )}
          <div className="profile-photo-controls">
            <input
              accept="image/jpeg,image/png,image/webp"
              aria-label="Choose profile image"
              onChange={(event) => {
                setPhotoFile(event.target.files?.[0] || null)
                setPhotoError('')
                setPhotoMessage('')
              }}
              ref={photoInput}
              type="file"
            />
            <button className="button button-outline" disabled={!photoFile || photoBusy || imageReviewPending} type="submit">
              {photoBusy ? 'Submitting…' : 'Submit for review'}
            </button>
          </div>
          {(photoError || photoMessage) && (
            <p className={photoError ? 'form-message form-error' : 'form-message form-success'} role={photoError ? 'alert' : 'status'}>
              {photoError || photoMessage}
            </p>
          )}
        </form>

        <form className="profile-form" onSubmit={submit}>
          <div className="account-form-heading">
            <div><span className="eyebrow">PERSONAL DETAILS</span><h2>Edit profile</h2></div>
            <span className="profile-private"><LockKeyhole size={13} /> Private to you</span>
          </div>
          <div className="readonly-google-details">
            <LockKeyhole size={13} />
            <span>Name and email are managed by your sign-in provider and can’t be edited here.</span>
          </div>
          <div className="profile-fields-row">
            <label>
              Name
              <span className="locked-field">
                <input aria-readonly="true" readOnly value={profile.displayName || user.displayName || ''} />
                <LockKeyhole size={14} />
              </span>
            </label>
            <label>
              Email
              <span className="locked-field">
                <input aria-readonly="true" readOnly type="email" value={user.email || ''} />
                <LockKeyhole size={14} />
              </span>
            </label>
          </div>
          <div className="profile-fields-row">
            <label>
              Date of birth
              <input max={localDateKey()} onChange={(event) => setDateOfBirth(event.target.value)} type="date" value={dateOfBirth} />
            </label>
            <label>
              Gender
              <select onChange={(event) => setGender(event.target.value)} value={gender}>
                <option value="">Choose an option</option>
                <option value="male">Male</option>
                <option value="female">Female</option>
                <option value="non-binary">Non-binary</option>
                <option value="other">Other</option>
                <option value="prefer-not-to-say">Prefer not to say</option>
              </select>
            </label>
          </div>
          {(error || message) && <p className={error ? 'form-message form-error' : 'form-message form-success'} role={error ? 'alert' : 'status'}>{error || message}</p>}
          <button className="button button-primary" disabled={saving} type="submit">
            {saving ? 'Saving…' : 'Save profile'}
          </button>
        </form>

        <div className="permanent-id">
          <div><span className="eyebrow">PERMANENT ACCOUNT ID</span><p>This unique 6-character ID never changes.</p></div>
          <div className="id-copy-row"><code>{permanentId}</code><button onClick={copyId} type="button" aria-label="Copy permanent account ID"><Copy size={15} /></button></div>
          {copied && <span className="copy-confirmation">Copied</span>}
        </div>
      </section>
    </main>
  )
}

export function SettingsPage({
  accountDeletionBackendReady,
  user,
  profile,
  permanentId,
  darkMode,
  onToggleDarkMode,
  onRequestDeletion,
  onCancelDeletion,
  onBack,
}) {
  const [currentEmailPassword, setCurrentEmailPassword] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [currentPasswordForChange, setCurrentPasswordForChange] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [deleteId, setDeleteId] = useState('')
  const [currentDeletePassword, setCurrentDeletePassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const hasPassword = user.providerData.some((provider) => provider.providerId === 'password')
  const deletionDate = toJsDate(profile.deletionScheduledAt)

  async function reauthenticate(password) {
    if (hasPassword) {
      if (!password) throw new Error('Enter your current password to continue.')
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password))
    } else {
      await reauthenticateWithPopup(user, new GoogleAuthProvider())
    }
  }

  async function saveEmail(event) {
    event.preventDefault()
    if (!newEmail.trim()) {
      setError('Enter the new email address.')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await reauthenticate(currentEmailPassword)
      await updateEmail(user, newEmail.trim())
      setNewEmail('')
      setCurrentEmailPassword('')
      setMessage('Your sign-in email has been updated.')
    } catch (updateError) {
      setError(accountError(updateError))
    } finally {
      setBusy(false)
    }
  }

  async function savePassword(event) {
    event.preventDefault()
    if (newPassword.length < 6) {
      setError('Choose a new password with at least 6 characters.')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await reauthenticate(currentPasswordForChange)
      await updatePassword(user, newPassword)
      setCurrentPasswordForChange('')
      setNewPassword('')
      setMessage('Your password has been updated.')
    } catch (updateError) {
      setError(accountError(updateError))
    } finally {
      setBusy(false)
    }
  }

  async function requestDeletion(event) {
    event.preventDefault()
    if (deleteId !== permanentId) {
      setError('Type your permanent account ID exactly to continue.')
      return
    }

    setBusy(true)
    setError('')
    setMessage('')
    try {
      await reauthenticate(currentDeletePassword)
      const scheduledAt = await onRequestDeletion()
      setDeleteId('')
      setCurrentDeletePassword('')
      setMessage(`Your account is scheduled for deletion on ${scheduledAt.toLocaleString()}.`)
    } catch (requestError) {
      setError(accountError(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function cancelDeletion() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await onCancelDeletion()
      setMessage('Account deletion has been cancelled.')
    } catch (cancelError) {
      setError(accountError(cancelError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="page-shell account-page">
      <button className="back-link" onClick={onBack} type="button"><ArrowLeft size={16} /> Back</button>
      <div className="account-page-heading">
        <span className="eyebrow">PREFERENCES & SECURITY</span>
        <h1>Settings.</h1>
        <p>Choose how your space looks and manage how you sign in.</p>
      </div>

      {(error || message) && <p className={error ? 'form-message form-error' : 'form-message form-success'} role={error ? 'alert' : 'status'}>{error || message}</p>}

      <section className="account-card settings-section">
        <div className="settings-title">
          <span className="settings-icon"><Moon size={18} /></span>
          <div><h2>Appearance</h2><p>Choose the look that feels right for you.</p></div>
        </div>
        <button className={`theme-toggle ${darkMode ? 'theme-on' : ''}`} onClick={onToggleDarkMode} type="button" role="switch" aria-checked={darkMode}>
          <span>{darkMode ? <Moon size={16} /> : <Sun size={16} />}</span>
          <strong>{darkMode ? 'Dark mode on' : 'Dark mode off'}</strong>
          <i><b /></i>
        </button>
      </section>

      <section className="account-card settings-section">
        <div className="settings-title">
          <span className="settings-icon"><KeyRound size={18} /></span>
          <div><h2>Sign-in method</h2><p>{hasPassword ? 'Manage your email and password.' : 'Your account is managed by Google.'}</p></div>
        </div>
        {hasPassword ? (
          <div className="credential-forms">
            <form className="settings-form" onSubmit={saveEmail}>
              <span className="settings-form-title"><Mail size={15} /> Change email</span>
              <label>New email<input autoComplete="email" onChange={(event) => setNewEmail(event.target.value)} required type="email" value={newEmail} /></label>
              <label>Current password<input autoComplete="current-password" onChange={(event) => setCurrentEmailPassword(event.target.value)} required type="password" value={currentEmailPassword} /></label>
              <button className="button button-outline" disabled={busy} type="submit">{busy ? 'Updating…' : 'Update email'}</button>
            </form>
            <form className="settings-form" onSubmit={savePassword}>
              <span className="settings-form-title"><KeyRound size={15} /> Change password</span>
              <label>Current password<input autoComplete="current-password" onChange={(event) => setCurrentPasswordForChange(event.target.value)} required type="password" value={currentPasswordForChange} /></label>
              <label>New password<input autoComplete="new-password" minLength="6" onChange={(event) => setNewPassword(event.target.value)} required type="password" value={newPassword} /></label>
              <button className="button button-outline" disabled={busy} type="submit">{busy ? 'Updating…' : 'Update password'}</button>
            </form>
          </div>
        ) : (
          <div className="google-account-note">
            <span className="google-g">G</span>
            <div><strong>Signed in with Google</strong><small>{user.email} · Manage your email and password in your Google account.</small></div>
          </div>
        )}
      </section>

      {accountDeletionBackendReady && (
        <section className={`account-card settings-section deletion-section ${deletionDate ? 'deletion-pending' : ''}`}>
          <div className="settings-title">
            <span className="settings-icon settings-icon-warning"><ShieldAlert size={18} /></span>
            <div><h2>Delete account</h2><p>Deletion starts a 7-day grace period before your data is permanently removed.</p></div>
          </div>
          {deletionDate ? (
            <div className="pending-deletion">
              <div className="pending-deletion-copy">
                <strong>Deletion scheduled</strong>
                <span>Your account and check-ins will be deleted on {deletionDate.toLocaleString()}.</span>
                <small>You can cancel any time before then.</small>
              </div>
              <button className="button button-outline" disabled={busy} onClick={cancelDeletion} type="button">
                {busy ? 'Please wait…' : 'Cancel deletion'}
              </button>
            </div>
          ) : (
            <form className="delete-account-form" onSubmit={requestDeletion}>
              <p className="deletion-warning">This action permanently deletes your sign-in and check-ins after seven days. It can be cancelled during the grace period.</p>
              <label>
                Type your permanent ID to confirm
                <input autoComplete="off" onChange={(event) => setDeleteId(event.target.value)} spellCheck="false" value={deleteId} />
              </label>
              {hasPassword && (
                <label>
                  Current password
                  <input autoComplete="current-password" onChange={(event) => setCurrentDeletePassword(event.target.value)} type="password" value={currentDeletePassword} />
                </label>
              )}
              <button className="button button-danger" disabled={busy || deleteId !== permanentId} type="submit">
                {busy ? 'Scheduling…' : 'Schedule account deletion'}
              </button>
            </form>
          )}
        </section>
      )}
    </main>
  )
}

export function PendingDeletionPage({ scheduledAt, onCancel, onSettings }) {
  const date = toJsDate(scheduledAt)

  return (
    <main className="page-shell pending-page">
      <section className="account-card pending-page-card">
        <div className="pending-icon"><ShieldAlert size={25} /></div>
        <span className="eyebrow">ACCOUNT DELETION REQUESTED</span>
        <h1>Your account is in its 7-day grace period.</h1>
        <p>
          Sign-in and check-ins are paused. Your account is scheduled for permanent deletion
          {date ? ` on ${date.toLocaleString()}` : ' after seven days'}.
        </p>
        <div className="pending-page-actions">
          <button className="button button-primary" onClick={onCancel} type="button">Cancel deletion</button>
          <button className="button button-outline" onClick={onSettings} type="button">Account settings</button>
        </div>
      </section>
    </main>
  )
}
