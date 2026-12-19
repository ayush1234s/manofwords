import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  ClipboardCheck,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Coins,
  Copy,
  Flame,
  Gift,
  Home,
  LockKeyhole,
  LogOut,
  Settings,
  ShieldCheck,
  Sparkles,
  Trophy,
  UserRound,
  X,
} from 'lucide-react'
import {
  createUserWithEmailAndPassword,
  getAdditionalUserInfo,
  getIdTokenResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth'
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage'
import { httpsCallable } from 'firebase/functions'
import { createPortal } from 'react-dom'
import { CalendarDetails, PendingDeletionPage, ProfilePage, SettingsPage } from './AccountPages'
import { accountDeletionBackendReady, auth, db, functions, storage } from './firebase'
import './App.css'

const CONTROLLED_REWARD_AMOUNTS = [40, 10, 20, 100, 80, 200, 95, 2, 3, 8]

function localDateKey(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function dateFromKey(key) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function shiftDateKey(key, amount) {
  const date = dateFromKey(key)
  date.setDate(date.getDate() + amount)
  return localDateKey(date)
}

function generatePermanentId() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const values = new Uint8Array(6)
  window.crypto.getRandomValues(values)
  return Array.from(values, (value) => alphabet[value % alphabet.length]).join('')
}

async function ensurePermanentId(uid) {
  const profileRef = doc(db, 'users', uid)
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = generatePermanentId()
    const candidateRef = doc(db, 'accountIds', candidate)
    const assignedId = await runTransaction(db, async (transaction) => {
      const profileSnapshot = await transaction.get(profileRef)
      const existingId = profileSnapshot.data()?.permanentId
      if (existingId) {
        const existingRef = doc(db, 'accountIds', existingId)
        const existingReservation = await transaction.get(existingRef)
        if (!existingReservation.exists()) {
          transaction.set(existingRef, { claimed: true })
        }
        return existingId
      }

      const candidateReservation = await transaction.get(candidateRef)
      if (candidateReservation.exists()) return ''

      transaction.set(candidateRef, { claimed: true })
      transaction.set(profileRef, { permanentId: candidate }, { merge: true })
      return candidate
    })
    if (assignedId) return assignedId
  }
  throw new Error('Could not generate a unique account ID. Please try again.')
}

function formatLongDate(key) {
  return dateFromKey(key).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}

function friendlyError(error) {
  const messages = {
    'auth/email-already-in-use': 'An account already exists for this email.',
    'auth/invalid-credential': 'That email and password combination was not recognized.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/invalid-phone-number': 'Enter a valid phone number in international format, such as +14155552671.',
    'auth/missing-phone-number': 'Enter your phone number to continue.',
    'auth/invalid-verification-code': 'That verification code is incorrect. Check the SMS and try again.',
    'auth/code-expired': 'That verification code has expired. Request a new code.',
    'auth/captcha-check-failed': 'Phone verification could not be completed. Refresh the page and try again.',
    'auth/operation-not-allowed': 'Phone sign-in is not enabled for this Firebase project.',
    'auth/quota-exceeded': 'SMS verification is temporarily unavailable for this project. Try again later.',
    'auth/popup-closed-by-user': 'The Google sign-in window was closed before finishing.',
    'auth/weak-password': 'Choose a password with at least 6 characters.',
    'auth/too-many-requests': 'Too many attempts. Please wait a moment and try again.',
    'permission-denied': 'Firebase denied this request. Check that Firestore rules are deployed.',
    'functions/unauthenticated': 'Please sign in again to continue.',
    'functions/failed-precondition': 'Please sign in again before scheduling account deletion.',
    'functions/not-found': 'The account-deletion service is not deployed. Upgrade Firebase to Blaze, then deploy the Functions backend.',
  }
  return messages[error?.code] || error?.message || 'Something went wrong. Please try again.'
}

function summarizeLogs(logs) {
  const ordered = [...logs].sort((a, b) => a.date.localeCompare(b.date))
  const totals = ordered.reduce(
    (result, entry) => {
      result[entry.status] += 1
      result.score = Math.max(0, result.score + (entry.status === 'controlled' ? 1 : -1))
      return result
    },
    { controlled: 0, relapse: 0, score: 0 },
  )
  return totals
}

function controlledRun(logs, today) {
  const byDate = new Map(logs.map((entry) => [entry.date, entry.status]))
  if (byDate.get(today) === 'relapse') return 0

  let date = byDate.get(today) === 'controlled' ? today : shiftDateKey(today, -1)
  let count = 0
  while (byDate.get(date) === 'controlled') {
    count += 1
    date = shiftDateKey(date, -1)
  }
  return count
}

function summarizeCoins(logs) {
  const ordered = [...logs].sort((a, b) => a.date.localeCompare(b.date))
  const ledger = []
  let balance = 0
  let totalEarned = 0
  let totalDeducted = 0
  let lifetimeControlledEarned = 0
  let milestoneBonusAwarded = false

  ordered.forEach((entry) => {
    if (entry.status === 'controlled') {
      const rewardAmount = controlledRewardAmount(entry)
      balance += rewardAmount
      totalEarned += rewardAmount
      lifetimeControlledEarned += rewardAmount
      ledger.push({
        date: entry.date,
        label: 'Controlled check-in',
        amount: rewardAmount,
        balance,
        type: 'earned',
      })
    } else {
      const penalty = entry.automatic ? 10 : 20
      const deducted = Math.min(balance, penalty)
      balance -= deducted
      totalDeducted += deducted
      ledger.push({
        date: entry.date,
        label: entry.automatic ? 'Automatic relapse' : 'Relapse',
        amount: -deducted,
        balance,
        type: 'deducted',
      })
    }

    if (!milestoneBonusAwarded && lifetimeControlledEarned >= 100_000_000) {
      balance += 100_000
      totalEarned += 100_000
      milestoneBonusAwarded = true
      ledger.push({
        date: entry.date,
        label: '100,000,000-coin milestone bonus',
        amount: 100_000,
        balance,
        type: 'bonus',
      })
    }
  })

  return { balance, totalEarned, totalDeducted, lifetimeControlledEarned, ledger }
}

function controlledRewardAmount(entry) {
  return CONTROLLED_REWARD_AMOUNTS.includes(entry.rewardAmount) ? entry.rewardAmount : 40
}

function formatCoins(value) {
  return new Intl.NumberFormat().format(value)
}

function Brand() {
  return (
    <a className="brand" href="#home" aria-label="Man of Words home">
      <span className="brand-mark">M</span>
      <span className="brand-name">
        MAN OF
        <strong>WORDS</strong>
      </span>
    </a>
  )
}

function AuthPanel({ authError, onClose, onError, onSuccess }) {
  const [mode, setMode] = useState('signup')
  const [authMethod, setAuthMethod] = useState('email')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [phoneNumber, setPhoneNumber] = useState('')
  const [verificationCode, setVerificationCode] = useState('')
  const [confirmationResult, setConfirmationResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const recaptchaVerifier = useRef(null)

  useEffect(() => () => recaptchaVerifier.current?.clear(), [])

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    onError('')
    try {
      if (mode === 'signup') {
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password)
        const displayName = name.trim()
        if (displayName) {
          await updateProfile(credential.user, { displayName })
        }
        await setDoc(
          doc(db, 'users', credential.user.uid),
          { displayName: displayName || credential.user.displayName || '', promiseAccepted: false },
          { merge: true },
        )
        onSuccess()
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password)
        onSuccess()
      }
    } catch (error) {
      onError(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  async function sendPhoneCode(event) {
    event.preventDefault()
    if (!/^\+[1-9]\d{7,14}$/.test(phoneNumber.trim())) {
      onError('Enter your phone number in international format, including the country code (for example, +14155552671).')
      return
    }

    setBusy(true)
    onError('')
    try {
      if (!recaptchaVerifier.current) {
        recaptchaVerifier.current = new RecaptchaVerifier(auth, 'phone-recaptcha', { size: 'invisible' })
      }
      const result = await signInWithPhoneNumber(auth, phoneNumber.trim(), recaptchaVerifier.current)
      setConfirmationResult(result)
      setVerificationCode('')
    } catch (error) {
      recaptchaVerifier.current?.clear()
      recaptchaVerifier.current = null
      onError(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  async function verifyPhoneCode(event) {
    event.preventDefault()
    if (!confirmationResult) return

    setBusy(true)
    onError('')
    try {
      const credential = await confirmationResult.confirm(verificationCode.trim())
      if (getAdditionalUserInfo(credential)?.isNewUser) {
        const displayName = mode === 'signup' ? name.trim() : ''
        if (displayName) {
          await updateProfile(credential.user, { displayName })
        }
        await setDoc(
          doc(db, 'users', credential.user.uid),
          { displayName: displayName || credential.user.displayName || '', promiseAccepted: false },
          { merge: true },
        )
      }
      onSuccess()
    } catch (error) {
      onError(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  function changeAuthMethod(method) {
    setAuthMethod(method)
    setConfirmationResult(null)
    setVerificationCode('')
    onError('')
  }

  async function signInWithGoogle() {
    setBusy(true)
    onError('')
    try {
      const credential = await signInWithPopup(auth, new GoogleAuthProvider())
      await setDoc(
        doc(db, 'users', credential.user.uid),
        { displayName: credential.user.displayName || '' },
        { merge: true },
      )
      onSuccess()
    } catch (error) {
      onError(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="auth-card" aria-labelledby="auth-title">
      <div className="auth-card-top">
        <span className="eyebrow">A PRIVATE PROMISE, KEPT DAILY</span>
        <span className="auth-lock"><LockKeyhole size={15} /> Private by design</span>
      </div>
      <h2 id="auth-title">{mode === 'signup' ? 'Start with your word.' : 'Welcome back.'}</h2>
      <p className="auth-intro">
        {authMethod === 'phone'
          ? mode === 'signup'
            ? 'Create your private account and verify your phone number.'
            : 'Verify your number to sign in. A new number will create an account after verification.'
          : mode === 'signup'
            ? 'Create your private account and make today count.'
            : 'Your next choice is always yours to make.'}
      </p>

      <button className="google-button" type="button" onClick={signInWithGoogle} disabled={busy}>
        <span className="google-g" aria-hidden="true">G</span>
        Continue with Google
      </button>
      <div className="form-divider"><span>or continue with {authMethod}</span></div>

      {authMethod === 'email' ? (
        <form className="auth-form" onSubmit={submit}>
          {mode === 'signup' && (
            <label>
              Your name
              <input
                autoComplete="name"
                onChange={(event) => setName(event.target.value)}
                placeholder="How should we greet you?"
                required
                value={name}
              />
            </label>
          )}
          <label>
            Email address
            <input
              autoComplete="email"
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              required
              type="email"
              value={email}
            />
          </label>
          <label>
            Password
            <input
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              minLength="6"
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 6 characters"
              required
              type="password"
              value={password}
            />
          </label>
          <button className="button button-primary auth-submit" disabled={busy} type="submit">
            {busy ? 'Please wait…' : mode === 'signup' ? 'Create my account' : 'Log in'}
            {!busy && <ArrowRight size={17} />}
          </button>
        </form>
      ) : (
        <form className="auth-form" onSubmit={sendPhoneCode}>
          {mode === 'signup' && (
            <label>
              Your name
              <input
                autoComplete="name"
                onChange={(event) => setName(event.target.value)}
                placeholder="How should we greet you?"
                required
                value={name}
              />
            </label>
          )}
          <label>
            Phone number
            <input
              autoComplete="tel"
              onChange={(event) => setPhoneNumber(event.target.value)}
              placeholder="+14155552671"
              required
              type="tel"
              value={phoneNumber}
            />
          </label>
          <p className="phone-auth-note">Include your country code. We’ll text you a one-time verification code.</p>
          <button className="button button-primary auth-submit" disabled={busy} type="submit">
            {busy ? 'Sending code…' : 'Send verification code'}
            {!busy && <ArrowRight size={17} />}
          </button>
        </form>
      )}
      <button
        className="auth-method-switch"
        disabled={busy}
        onClick={() => changeAuthMethod(authMethod === 'email' ? 'phone' : 'email')}
        type="button"
      >
        {authMethod === 'email' ? 'Use phone number instead' : 'Use email instead'}
      </button>
      <div id="phone-recaptcha" />

      <p className="auth-switch">
        {mode === 'signup' ? 'Already have an account?' : 'New here?'}
        <button
          onClick={() => {
            setMode(mode === 'signup' ? 'login' : 'signup')
            setConfirmationResult(null)
            onError('')
          }}
          type="button"
        >
          {mode === 'signup' ? 'Log in' : 'Create an account'}
        </button>
      </p>
      {onClose && <button className="auth-close" onClick={onClose} aria-label="Close sign in"><X size={18} /></button>}
      {confirmationResult && createPortal(
        <div className="modal-backdrop otp-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            setConfirmationResult(null)
            onError('')
          }
        }}>
          <section className="otp-dialog" role="dialog" aria-modal="true" aria-labelledby="otp-title">
            <button className="celebration-close" onClick={() => { setConfirmationResult(null); onError('') }} aria-label="Close verification" type="button"><X size={18} /></button>
            <span className="eyebrow">PHONE VERIFICATION</span>
            <h2 id="otp-title">Enter your code.</h2>
            <p>We sent a one-time code to <strong>{phoneNumber}</strong>.</p>
            <form className="auth-form" onSubmit={verifyPhoneCode}>
              <label>
                6-digit verification code
                <input
                  autoComplete="one-time-code"
                  autoFocus
                  inputMode="numeric"
                  maxLength="6"
                  onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, ''))}
                  pattern="[0-9]{6}"
                  placeholder="000000"
                  required
                  value={verificationCode}
                />
              </label>
              <button className="button button-primary auth-submit" disabled={busy || verificationCode.length !== 6} type="submit">
                {busy ? 'Verifying…' : 'Verify and continue'}
                {!busy && <ArrowRight size={17} />}
              </button>
            </form>
            {authError && <p className="otp-error" role="alert">{authError}</p>}
            <div className="otp-actions">
              <button className="auth-method-switch" disabled={busy} onClick={sendPhoneCode} type="button">Resend code</button>
              <button className="auth-method-switch" disabled={busy} onClick={() => { setConfirmationResult(null); setVerificationCode(''); onError('') }} type="button">Change number</button>
            </div>
          </section>
        </div>,
        document.body,
      )}
    </section>
  )
}

function Calendar({ today, logs, selectedDate, onSelectDate, visibleMonth, onMonthChange }) {
  const date = new Date(visibleMonth.year, visibleMonth.month, 1)
  const monthLabel = date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  const startOffset = (date.getDay() + 6) % 7
  const daysInMonth = new Date(visibleMonth.year, visibleMonth.month + 1, 0).getDate()
  const logByDate = new Map(logs.map((entry) => [entry.date, entry.status]))
  const isCurrentMonth = visibleMonth.year === dateFromKey(today).getFullYear()
    && visibleMonth.month === dateFromKey(today).getMonth()
  const canGoForward = !isCurrentMonth

  return (
    <div className="calendar-card">
      <div className="calendar-heading">
        <div>
          <span className="eyebrow">YOUR CALENDAR</span>
          <h2>{monthLabel}</h2>
        </div>
        <div className="month-controls">
          <button
            aria-label="Previous month"
            onClick={() => onMonthChange(-1)}
            type="button"
          ><ChevronLeft size={18} /></button>
          <button
            aria-label="Next month"
            disabled={!canGoForward}
            onClick={() => onMonthChange(1)}
            type="button"
          ><ChevronRight size={18} /></button>
        </div>
      </div>
      <div className="calendar-grid calendar-weekdays" aria-hidden="true">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => <span key={day}>{day}</span>)}
      </div>
      <div className="calendar-grid calendar-days">
        {Array.from({ length: startOffset }, (_, index) => <span className="calendar-empty" key={`empty-${index}`} />)}
        {Array.from({ length: daysInMonth }, (_, index) => {
          const day = index + 1
          const key = `${visibleMonth.year}-${String(visibleMonth.month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
          const isFuture = key > today
          const status = logByDate.get(key)
          return (
            <button
              aria-current={key === today ? 'date' : undefined}
              aria-label={`${formatLongDate(key)}${status ? `, ${status}` : isFuture ? ', unavailable' : key < today ? ', view only' : ', open'}`}
              aria-disabled={isFuture}
              className={[
                'calendar-day',
                key === selectedDate ? 'is-selected' : '',
                key === today ? 'is-today' : '',
                status ? `is-${status}` : '',
                isFuture ? 'is-locked' : '',
                key < today ? 'is-past' : '',
              ].filter(Boolean).join(' ')}
              key={key}
              onClick={() => onSelectDate(key)}
              type="button"
            >
              {day}
              {status && (status === 'relapse'
                ? <X className="day-lock" size={10} aria-hidden="true" />
                : <CheckCircle2 className="day-lock" size={10} aria-hidden="true" />)}
            </button>
          )
        })}
      </div>
      <div className="calendar-legend">
        <span><i className="legend-dot controlled-dot" /> Controlled</span>
        <span><i className="legend-dot relapse-dot" /> Relapse</span>
        <span><i className="legend-dot today-dot" /> Today</span>
      </div>
      <p className="calendar-note"><LockKeyhole size={13} /> Past check-ins are view-only. New check-ins are available today.</p>
    </div>
  )
}

function CheckInPanel({ date, today, status, entry, coinEntry, onChoose, saving, logs, now }) {
  const isToday = date === today
  const run = controlledRun(logs, today)
  const alreadyChecked = Boolean(status)
  const checkedAt = entry?.recordedAt
    ? new Date(entry.recordedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : ''

  return (
    <section className={`checkin-card ${status ? `checkin-${status}` : ''}`}>
      <div className="checkin-topline">
        <span className="eyebrow">{isToday ? 'TODAY’S CHECK-IN' : 'PAST CHECK-IN'}</span>
        {status && (
          <span className={`status-pill status-${status}`}>
            <LockKeyhole size={12} /> {status === 'controlled' ? 'Controlled' : 'Relapse'}
          </span>
        )}
      </div>
      <p className="checkin-date">{formatLongDate(date)}</p>
      <p className="checkin-clock"><Clock3 size={13} /> {now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} <span>LOCAL TIME</span></p>
      {isToday && !alreadyChecked ? (
        <>
          <h2>How did you show up for yourself?</h2>
          <p className="checkin-copy">Choose honestly. This is a private record, not a judgment.</p>
          <div className="choice-list">
            <button
              className="choice-button choice-controlled"
              disabled={saving}
              onClick={() => onChoose('controlled')}
              type="button"
            >
              <span className="choice-icon"><Check size={20} /></span>
              <span><strong>I controlled the wrong activity</strong><small>I kept the promise I made to myself.</small></span>
              <ArrowRight className="choice-arrow" size={18} />
            </button>
            <button
              className="choice-button choice-relapse"
              disabled={saving}
              onClick={() => onChoose('relapse')}
              type="button"
            >
              <span className="choice-icon"><ArrowRight size={20} /></span>
              <span><strong>I relapsed</strong><small>I’ll learn from today and begin again.</small></span>
              <ArrowRight className="choice-arrow" size={18} />
            </button>
          </div>
          <div className="checkin-assurance"><LockKeyhole size={14} /> Your answer is private and can’t be edited later.</div>
        </>
      ) : (
        <div className="checkin-result">
          {status ? (
            <>
              <div className={`result-icon result-${status}`}>
                {status === 'controlled' ? <CheckCircle2 size={26} /> : <Sparkles size={25} />}
              </div>
              <h2>{status === 'controlled' ? 'You kept your word.' : 'Tomorrow is a new choice.'}</h2>
              <p>
                {status === 'controlled'
                  ? 'Take a moment to recognize the choice you made for yourself.'
                  : 'One difficult day does not define you. Return when you’re ready.'}
              </p>
              {coinEntry && coinEntry.amount !== 0 && (
                <p className={`checkin-coin-note ${coinEntry.amount > 0 ? 'coin-earned' : 'coin-deducted'}`}>
                  <Coins size={14} />
                  {coinEntry.amount > 0
                    ? `+${formatCoins(coinEntry.amount)} Super Coins earned today`
                    : `${formatCoins(Math.abs(coinEntry.amount))} Super Coins deducted`}
                </p>
              )}
              {checkedAt && <p className="checkin-recorded">Saved today at {checkedAt}</p>}
            </>
          ) : isToday ? (
            <>
              <div className="result-icon result-pending"><Clock3 size={24} /></div>
              <h2>Your day is still yours.</h2>
              <p>Make your check-in before the day ends. An unfinished day will be recorded as a relapse tomorrow.</p>
            </>
          ) : date > today ? (
            <>
              <div className="result-icon result-pending"><LockKeyhole size={24} /></div>
              <h2>One day at a time.</h2>
              <p>Future check-ins become available when that day arrives.</p>
            </>
          ) : (
            <>
              <div className="result-icon result-pending"><Clock3 size={24} /></div>
              <h2>No check-in recorded.</h2>
              <p>This day has passed. Only today’s check-in can be submitted or changed.</p>
            </>
          )}
          {isToday && status === 'controlled' && run > 0 && (
            <div className="current-run-note"><Flame size={15} /> {run} day{run === 1 ? '' : 's'} of showing up</div>
          )}
        </div>
      )}
      {saving && <div className="saving-indicator">Saving your check-in…</div>}
    </section>
  )
}

function StreakPage({ logs, today, displayName, coins, onCoinsClick, onBack }) {
  const summary = summarizeLogs(logs)
  const run = controlledRun(logs, today)
  const history = [...logs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40)
  const [selectedEntry, setSelectedEntry] = useState(null)
  const recordedAt = selectedEntry?.recordedAt ? new Date(selectedEntry.recordedAt) : null

  return (
    <main className="page-shell streak-page">
      <button className="back-link" onClick={onBack} type="button"><ArrowLeft size={16} /> Back to today</button>
      <section className="streak-hero">
        <div className="streak-orbit"><Flame size={35} fill="currentColor" /></div>
        <span className="eyebrow">YOUR JOURNEY, DAY BY DAY</span>
        <h1>Progress is a practice.</h1>
        <p>Every honest check-in is part of your story. Keep going, one day at a time.</p>
        <div className="streak-number"><Flame size={25} />{summary.score}<span>word streak</span></div>
        <small className="streak-definition">Controlled adds one. A relapse takes one away.</small>
      </section>

      <section className="stats-row" aria-label="Check-in totals">
        <article className="stat-card">
          <span className="stat-symbol stat-good"><CheckCircle2 size={20} /></span>
          <span className="stat-value">{summary.controlled}</span>
          <span className="stat-label">Days controlled</span>
        </article>
        <article className="stat-card">
          <span className="stat-symbol stat-relapse"><ArrowRight size={20} /></span>
          <span className="stat-value">{summary.relapse}</span>
          <span className="stat-label">Relapse days</span>
        </article>
        <article className="stat-card">
          <span className="stat-symbol stat-run"><Flame size={20} /></span>
          <span className="stat-value">{run}</span>
          <span className="stat-label">Current controlled run</span>
        </article>
        <button className="stat-card stat-card-coins" onClick={onCoinsClick} type="button">
          <span className="stat-symbol stat-coins"><Coins size={20} /></span>
          <span className="stat-value">{formatCoins(coins.balance)}</span>
          <span className="stat-label">Super Coins balance · View rewards</span>
        </button>
      </section>

      <section className="history-card">
        <div className="history-heading">
          <div><span className="eyebrow">YOUR CHECK-INS</span><h2>Recent days</h2></div>
          <span className="history-private"><LockKeyhole size={13} /> Only you can see this</span>
        </div>
        {history.length ? (
          <div className="history-list">
            {history.map((entry) => (
              <button
                className="history-entry"
                key={entry.date}
                onClick={() => setSelectedEntry(entry)}
                type="button"
                aria-label={`Show details for ${formatLongDate(entry.date)}`}
              >
                <span className={`history-icon history-${entry.status}`}>
                  {entry.status === 'controlled' ? <Check size={16} /> : <ArrowRight size={16} />}
                </span>
                <span className="history-day">{formatLongDate(entry.date)}</span>
                <span className={`history-label history-label-${entry.status}`}>
                  {entry.automatic ? 'Auto relapse' : entry.status === 'controlled' ? 'Controlled' : 'Relapse'}
                </span>
                <ArrowRight className="history-entry-arrow" size={15} />
              </button>
            ))}
          </div>
        ) : (
          <div className="empty-history"><CalendarDays size={25} /><p>Your check-ins will appear here.</p></div>
        )}
      </section>
      {selectedEntry && (
        <div className="modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSelectedEntry(null)
        }}>
          <section className="celebration-card history-detail-card" role="dialog" aria-modal="true" aria-labelledby="history-detail-title">
            <button className="celebration-close" onClick={() => setSelectedEntry(null)} aria-label="Close check-in details" type="button"><X size={18} /></button>
            <div className={`result-icon result-${selectedEntry.status}`}>
              {selectedEntry.status === 'controlled' ? <CheckCircle2 size={26} /> : <Sparkles size={25} />}
            </div>
            <span className="eyebrow">{selectedEntry.automatic ? 'AUTOMATIC CHECK-IN' : 'YOUR CHECK-IN'}</span>
            <h2 id="history-detail-title">
              {selectedEntry.automatic ? 'Automatically recorded as a relapse' : `${selectedEntry.status === 'controlled' ? 'Controlled' : 'Relapse'} check-in`}
            </h2>
            {selectedEntry.automatic && (
              <p>No feedback was submitted for this day, so it was automatically recorded as a relapse.</p>
            )}
            <dl className="history-detail-list">
              <div><dt>Username</dt><dd>{displayName}</dd></div>
              <div><dt>Check-in date</dt><dd>{formatLongDate(selectedEntry.date)}</dd></div>
              <div>
                <dt>{selectedEntry.automatic ? 'Automatically recorded' : 'Submitted at'}</dt>
                <dd>{recordedAt && !Number.isNaN(recordedAt.getTime())
                  ? recordedAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
                  : 'Time unavailable'}</dd>
              </div>
              <div>
                <dt>Choice</dt>
                <dd>{selectedEntry.automatic
                  ? 'No feedback submitted — relapse recorded automatically'
                  : selectedEntry.status === 'controlled' ? 'I controlled the wrong activity' : 'I relapsed'}</dd>
              </div>
            </dl>
            <button className="button button-primary" onClick={() => setSelectedEntry(null)} type="button">Done</button>
          </section>
        </div>
      )}
    </main>
  )
}

function CoinsPage({ coins, onBack }) {
  const cashOutTarget = 100_000
  const cashOutProgress = Math.min(coins.balance / cashOutTarget, 1) * 100
  const milestoneProgress = Math.min(coins.lifetimeControlledEarned / 100_000_000, 1) * 100
  const rupeeValue = (coins.balance / 1000).toFixed(2)
  const entries = [...coins.ledger].reverse()
  const [ledgerPage, setLedgerPage] = useState(1)
  const [cashOutDialogOpen, setCashOutDialogOpen] = useState(false)
  const [upiId, setUpiId] = useState('')
  const [cashOutMessage, setCashOutMessage] = useState('')
  const pageSize = 8
  const pageCount = Math.max(1, Math.ceil(entries.length / pageSize))
  const currentPage = Math.min(ledgerPage, pageCount)
  const pageNumbers = []
  for (let page = 1; page <= pageCount; page += 1) {
    if (page === 1 || page === pageCount || Math.abs(page - currentPage) <= 1) pageNumbers.push(page)
  }
  const pageControls = pageNumbers.reduce((controls, page, index) => {
    if (index > 0 && page - pageNumbers[index - 1] > 1) {
      controls.push({ key: `gap-${page}`, label: '…' })
    }
    controls.push({ key: `page-${page}`, label: String(page), page })
    return controls
  }, [])
  const visibleEntries = entries.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const cashOutEligible = coins.balance >= cashOutTarget

  function openCashOutDialog() {
    setUpiId('')
    setCashOutMessage('')
    setCashOutDialogOpen(true)
  }

  function closeCashOutDialog() {
    setCashOutDialogOpen(false)
    setUpiId('')
    setCashOutMessage('')
  }

  function requestCashOut(event) {
    event.preventDefault()
    setCashOutMessage('')

    if (!cashOutEligible) {
      setCashOutMessage(`You do not have the required coins right now. You can withdraw once you have ${formatCoins(cashOutTarget)} coins.`)
      return
    }

    if (!/^[6-9]\d{9}@[A-Za-z][A-Za-z0-9.-]{1,63}$/.test(upiId.trim())) {
      setCashOutMessage('Enter a valid UPI ID with your 10-digit Indian mobile number, such as 9876543210@ptyes or 9876543210@okaxis.')
      return
    }

    setCashOutMessage('Your balance is eligible, but UPI withdrawals are not enabled yet. No money was sent and your UPI ID was not saved.')
  }

  return (
    <main className="page-shell coins-page">
      <button className="back-link" onClick={onBack} type="button"><ArrowLeft size={16} /> Back to streak</button>
      <div className="account-page-heading coins-page-heading">
        <span className="eyebrow">YOUR REWARDS</span>
        <h1>Super coins.</h1>
        <p>Every controlled check-in earns a random Super Coins reward. Your check-ins keep a transparent record of every award and deduction.</p>
      </div>

      <section className="coins-overview-card flex flex-col items-center rounded-xl border border-[#dfe8df] bg-gradient-to-br from-[#eef5ee] via-white to-[#f8f6ee] px-8 pt-7 text-center shadow-[0_8px_24px_rgba(27,76,54,0.07)] max-[560px]:px-[14px]">
        <div className="coins-overview-top flex items-center gap-2.5">
          <span className="coins-emblem grid h-11 w-11 place-items-center rounded-full border border-[#e5dcc9] bg-[#f7f1e4] text-[#9a7433]"><Coins size={24} /></span>
          <span className="eyebrow">AVAILABLE SUPER COINS</span>
        </div>
        <strong className="coins-balance mt-3 text-[clamp(42px,7vw,61px)] font-extrabold leading-none tracking-[-2px]">{formatCoins(coins.balance)}</strong>
        <span className="coins-value-estimate mt-2 text-xs">At the displayed rate: ₹{rupeeValue}</span>
        <div className="coins-summary-stats mt-6 grid w-full grid-cols-3 gap-3 border-t px-0 py-[18px]">
          <div className="flex flex-col gap-1"><span>Total earned</span><strong>+{formatCoins(coins.totalEarned)}</strong></div>
          <div className="flex flex-col gap-1"><span>Total deducted</span><strong>-{formatCoins(coins.totalDeducted)}</strong></div>
          <div className="flex flex-col gap-1"><span>Conversion rate</span><strong>1,000 = ₹1</strong></div>
        </div>
      </section>

      <section className="coin-goals-grid my-4 grid grid-cols-1 gap-[13px] min-[561px]:grid-cols-2" aria-label="Coin goals">
        <article className="coin-goal-card flex min-w-0 flex-col items-start rounded-xl border border-[#dfe8df] bg-white p-5 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md">
          <div className="coin-goal-icon mb-4 grid h-10 w-10 place-items-center rounded-lg bg-[#eaf3ea] text-[#2a664f]"><Coins size={20} /></div>
          <span className="eyebrow">CASH-OUT THRESHOLD</span>
          <h2>₹100 cash-out target</h2>
          <p>Withdrawals start at 100,000 coins, at the displayed rate of 1,000 coins per rupee.</p>
          <div className="coin-progress-track mt-4 h-2 w-full overflow-hidden rounded-full bg-[#e8eee8]" role="progressbar" aria-label="Progress toward cash-out threshold" aria-valuenow={Math.round(cashOutProgress)} aria-valuemin="0" aria-valuemax="100">
            <span className="h-full rounded-full bg-[#6b9271]" style={{ width: `${cashOutProgress}%` }} />
          </div>
          <small>{formatCoins(coins.balance)} / {formatCoins(cashOutTarget)} coins</small>
          <button
            className="button coin-unavailable-button cursor-pointer rounded-lg border-0 bg-[#2a664f] text-white shadow-sm transition hover:-translate-y-0.5 hover:bg-[#1d4d3c] hover:shadow-md"
            onClick={openCashOutDialog}
            type="button"
          >
            Check cash-out
          </button>
          <p className="coin-service-note">UPI withdrawals are not enabled yet.</p>
        </article>

        <article className="coin-goal-card coin-bonus-goal flex min-w-0 flex-col items-start rounded-xl border border-[#e8e3d6] bg-white p-5 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md">
          <div className="coin-goal-icon mb-4 grid h-10 w-10 place-items-center rounded-lg bg-[#f7f1e4] text-[#9a7433]"><Trophy size={20} /></div>
          <span className="eyebrow">LIFETIME EARNING MILESTONE</span>
          <h2>100,000,000 coins</h2>
          <p>Reach this lifetime earned total to receive a 100,000-coin bonus in your tracker.</p>
          <div className="coin-progress-track mt-4 h-2 w-full overflow-hidden rounded-full bg-[#f0ede6]" role="progressbar" aria-label="Progress toward lifetime bonus" aria-valuenow={Math.round(milestoneProgress)} aria-valuemin="0" aria-valuemax="100">
            <span className="h-full rounded-full bg-[#b39a69]" style={{ width: `${milestoneProgress}%` }} />
          </div>
          <small>{formatCoins(coins.lifetimeControlledEarned)} / 100,000,000 lifetime coins earned</small>
        </article>
      </section>

      <p className="coin-disclaimer">
        Super Coins are in-app points. UPI cash-outs are not enabled.
      </p>

      <section className="history-card coin-ledger-card">
        <div className="history-heading">
          <div><span className="eyebrow">FULL TRANSACTION HISTORY</span><h2>Earned and deducted</h2></div>
          <span className="history-private"><LockKeyhole size={13} /> Only you can see this</span>
        </div>
        {entries.length ? (
          <div className="coin-ledger-scroll overflow-x-auto">
            <table className="coin-ledger-table w-full border-collapse text-left">
              <thead>
                <tr className="bg-[#f3f6f1]">
                  <th>Date</th><th>Activity</th><th>Coins</th><th>Balance</th>
                </tr>
              </thead>
              <tbody>
                {visibleEntries.map((entry, index) => {
                  const tone = entry.type === 'bonus'
                    ? 'bg-[#f7f1e4] text-[#80652f]'
                    : entry.type === 'deducted'
                      ? 'bg-[#f7eeea] text-[#9c5b4f]'
                      : 'bg-[#eaf3ea] text-[#2a664f]'
                  const ledgerTypeClass = `coin-ledger-${entry.type}`

                  return (
                    <tr className="transition-colors even:bg-[#f8faf7] hover:bg-[#eff5ee]" key={`${entry.date}-${entry.type}-${index}`}>
                      <td><span className="text-xs font-medium text-slate-500">{dateFromKey(entry.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</span></td>
                      <td><span className={`coin-ledger-activity ${ledgerTypeClass} inline-flex rounded-full px-2.5 py-1 text-[10px] font-semibold ${tone}`}>{entry.label}</span></td>
                      <td>
                        <span className={`coin-ledger-amount ${ledgerTypeClass} inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${tone}`}>
                          {entry.amount > 0 ? '+' : ''}{formatCoins(entry.amount)} <Coins size={12} />
                        </span>
                      </td>
                      <td><span className="font-semibold text-slate-700">{formatCoins(entry.balance)}</span></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="coin-pagination flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-2 py-4">
              <span className="text-xs text-slate-500">
                Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, entries.length)} of {entries.length} entries
              </span>
              <nav className="flex items-center gap-1" aria-label="Coin ledger pages">
                <button
                  aria-label="Previous page"
                  className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200 text-slate-600 transition hover:bg-emerald-50 disabled:opacity-40"
                  disabled={currentPage === 1}
                  onClick={() => setLedgerPage(currentPage - 1)}
                  type="button"
                ><ChevronLeft size={16} /></button>
                {pageControls.map((item) => item.page ? (
                  <button
                    aria-current={currentPage === item.page ? 'page' : undefined}
                    className={`grid h-8 min-w-8 place-items-center rounded-lg px-2 text-xs font-semibold transition ${currentPage === item.page ? 'bg-emerald-700 text-white shadow-sm' : 'text-slate-600 hover:bg-emerald-50'}`}
                    key={item.key}
                    onClick={() => setLedgerPage(item.page)}
                    type="button"
                  >{item.label}</button>
                ) : (
                  <span className="px-1 text-slate-400" key={item.key}>{item.label}</span>
                ))}
                <button
                  aria-label="Next page"
                  className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200 text-slate-600 transition hover:bg-emerald-50 disabled:opacity-40"
                  disabled={currentPage === pageCount}
                  onClick={() => setLedgerPage(currentPage + 1)}
                  type="button"
                ><ChevronRight size={16} /></button>
              </nav>
            </div>
          </div>
        ) : (
          <div className="empty-history"><Coins size={25} /><p>Your coin activity will appear here after your first check-in.</p></div>
        )}
        <p className="coin-deduction-note">A relapse deducts up to 20 available coins; an automatic relapse deducts up to 10. The balance never goes below zero.</p>
      </section>
      {cashOutDialogOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeCashOutDialog()
        }}>
          <section className="celebration-card coin-cashout-dialog" role="dialog" aria-modal="true" aria-labelledby="cashout-dialog-title">
            <button className="celebration-close" onClick={closeCashOutDialog} aria-label="Close cash-out information" type="button"><X size={18} /></button>
            <div className="cashout-dialog-icon mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-[#f7f1e4] text-[#9a7433]">
              <Coins size={26} />
            </div>
            <span className="eyebrow">{cashOutEligible ? 'CASH-OUT MINIMUM REACHED' : 'KEEP BUILDING YOUR BALANCE'}</span>
            <h2 id="cashout-dialog-title">Withdraw Super Coins</h2>
            <div className="cashout-balance">
              <span>Total coins</span>
              <strong><Coins size={17} /> {formatCoins(coins.balance)}</strong>
            </div>
            <div className="upi-apps" aria-label="UPI payment app examples">
              <span className="upi-app upi-app-mark">UPI</span>
              <span className="upi-app upi-app-google">G</span>
              <span className="upi-app upi-app-phone">पे</span>
              <span className="upi-app upi-app-paytm">paytm</span>
              <span className="upi-apps-caption">UPI app examples</span>
            </div>
            <form className="cashout-form" onSubmit={requestCashOut}>
              <label htmlFor="cashout-upi">UPI ID / VPA</label>
              <input
                autoCapitalize="none"
                autoComplete="off"
                id="cashout-upi"
                inputMode="email"
                onChange={(event) => {
                  setUpiId(event.target.value)
                  setCashOutMessage('')
                }}
                placeholder="9876543210@ptyes"
                required
                spellCheck="false"
                type="text"
                value={upiId}
              />
              <div className="cashout-conversion">
                <span>Estimated value <small>(1,000 coins = ₹1)</small></span>
                <strong>₹{rupeeValue}</strong>
              </div>
              {!cashOutEligible && (
                <p className="cashout-threshold-note">
                  Withdrawals start at {formatCoins(cashOutTarget)} coins (₹100). You need {formatCoins(cashOutTarget - coins.balance)} more.
                </p>
              )}
              {cashOutMessage && (
                <p className="cashout-result" role="status">{cashOutMessage}</p>
              )}
              <button className="button button-primary" type="submit">Withdraw</button>
            </form>
            <p className="cashout-security-note mx-auto mt-3 rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-500">
              Your UPI ID is not saved or sent. End-to-end encrypted payouts are not configured, so no withdrawal can be processed yet.
            </p>
          </section>
        </div>
      )}
    </main>
  )
}

const REWARD_OFFERS = [
  {
    id: 'lenskart',
    minimumBalance: 200,
    title: 'Lenskart Gold Membership',
    value: 'Free for 1 year · worth ₹800',
    code: 'AFFLDGP1-2T6UEJ-EU3DN',
    expiryDate: '2027-02-16',
  },
  {
    id: 'amazon',
    minimumBalance: 1_000,
    title: 'Amazon Voucher',
    value: '₹1,000 OFF',
    code: 'DEMO-AMZ-1000',
    expiryDate: '2026-12-31',
  },
]

function RewardsPage({ coins, displayName, now, onBack }) {
  const [copiedCode, setCopiedCode] = useState('')
  const [toast, setToast] = useState('')
  const [toastError, setToastError] = useState(false)
  const highestBalance = coins.ledger.reduce(
    (highest, entry) => Math.max(highest, entry.balance),
    0,
  )
  const unlockedRewards = REWARD_OFFERS.filter((reward) => highestBalance >= reward.minimumBalance)
  const today = localDateKey(new Date(now))

  async function copyCoupon(code) {
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(code)
      setToast('Coupon code copied')
      setToastError(false)
    } catch {
      setToast('Could not copy coupon code')
      setToastError(true)
    }
    window.setTimeout(() => {
      setToast('')
      setCopiedCode('')
    }, 2500)
  }

  return (
    <main className="page-shell rewards-page">
      <button className="back-link" onClick={onBack} type="button"><ArrowLeft size={16} /> Back</button>
      <div className="account-page-heading rewards-page-heading">
        <span className="eyebrow">YOUR REWARDS</span>
        <h1>{displayName}’s rewards.</h1>
        <p>Your unlocked rewards and their expiry dates are shown here.</p>
      </div>
      {unlockedRewards.length ? (
        <section className="reward-list" aria-label="Your unlocked rewards">
          {unlockedRewards.map((reward) => {
            const expired = today > reward.expiryDate
            const expiryLabel = dateFromKey(reward.expiryDate).toLocaleDateString(undefined, {
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            })

            return (
              <details className={`reward-detail-card ${expired ? 'reward-expired' : ''}`} key={reward.id}>
                <summary className="reward-card-summary">
                  <span className="reward-detail-icon"><Gift size={22} /></span>
                  <span className="reward-card-copy">
                    <span className="eyebrow">UNLOCKED REWARD</span>
                    <strong>{reward.title}</strong>
                    <span>{reward.value}</span>
                    <span className="reward-expiry">{expired ? 'Expired on' : 'Expires on'} {expiryLabel}</span>
                  </span>
                  <span className="reward-card-action">
                    <span className="reward-open-label">Open</span>
                    <span className="reward-close-label">Close</span>
                    <ArrowRight size={14} />
                  </span>
                </summary>
                <div className="reward-card-details">
                  <span>REWARD DETAILS</span>
                  <strong>{reward.value}</strong>
                  <p>Use this offer before its expiry date. Redemption is subject to the issuer’s terms.</p>
                  <div className="reward-offer-code">
                    <span>COUPON CODE</span>
                    <div className="reward-code-row">
                      <code>{reward.code}</code>
                      <button
                        aria-label={`Copy coupon code ${reward.code}`}
                        className="copy-coupon-button"
                        onClick={() => copyCoupon(reward.code)}
                        type="button"
                      >
                        {copiedCode === reward.code ? <Check size={15} /> : <Copy size={15} />}
                        <span>{copiedCode === reward.code ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </details>
            )
          })}
        </section>
      ) : (
        <section className="account-card rewards-empty">
          <Gift size={24} />
          <h2>No rewards yet</h2>
          <p>Earn 200 Super Coins to unlock the Lenskart reward. Earn 1,000 to unlock the Amazon voucher.</p>
        </section>
      )}
      {toast && <div className={`app-toast ${toastError ? 'app-toast-error' : ''}`} role={toastError ? 'alert' : 'status'}>{toast}</div>}
    </main>
  )
}

function ProfileImageReviewPage({ reviews, loading, onApprove, onReject, onBack }) {
  return (
    <main className="page-shell account-page image-review-page">
      <button className="back-link" onClick={onBack} type="button"><ArrowLeft size={16} /> Back</button>
      <div className="account-page-heading">
        <span className="eyebrow">ADMIN REVIEW</span>
        <h1>Profile images.</h1>
        <p>Review submitted profile photos before they appear on an account.</p>
      </div>
      {loading ? (
        <div className="data-loading"><span className="loading-dot" /> Loading image submissions…</div>
      ) : reviews.length ? (
        <section className="image-review-list" aria-label="Pending profile images">
          {reviews.map((review) => (
            <article className="account-card image-review-card" key={review.uid}>
              <img src={review.photoURL} alt={`Submitted profile photo for account ${review.uid}`} />
              <div className="image-review-copy">
                <span className="eyebrow">PENDING APPROVAL</span>
                <strong>Account {review.uid.slice(0, 8)}</strong>
                <code>{review.storagePath}</code>
                <span>{review.submittedAt?.toDate?.().toLocaleString() || 'Recently submitted'}</span>
              </div>
              <div className="image-review-actions">
                <button className="button button-outline" onClick={() => onReject(review)} type="button">Reject</button>
                <button className="button button-primary" onClick={() => onApprove(review)} type="button">Approve</button>
              </div>
            </article>
          ))}
        </section>
      ) : (
        <section className="account-card rewards-empty">
          <ClipboardCheck size={24} />
          <h2>No images awaiting review</h2>
          <p>New profile photo submissions will appear here.</p>
        </section>
      )}
    </main>
  )
}

function NotFoundPage() {
  return (
    <main className="not-found-page">
      <section>
        <span className="eyebrow">404</span>
        <h1>Page not found.</h1>
        <p>Reward details are available from the Rewards navigation.</p>
        <a className="button button-primary" href="/">Go to home</a>
      </section>
    </main>
  )
}

function App() {
  const [user, setUser] = useState(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [authReady, setAuthReady] = useState(false)
  const [today, setToday] = useState(() => localDateKey())
  const todayRef = useRef(today)
  const [clock, setClock] = useState(() => new Date())
  const [logs, setLogs] = useState([])
  const [profile, setProfile] = useState({})
  const [profilePhotoReview, setProfilePhotoReview] = useState(null)
  const [pendingImageReviews, setPendingImageReviews] = useState([])
  const [reviewsLoading, setReviewsLoading] = useState(false)
  const [profileLoaded, setProfileLoaded] = useState(false)
  const [promiseAccepted, setPromiseAccepted] = useState(false)
  const [agreementChecked, setAgreementChecked] = useState(false)
  const [view, setView] = useState('home')
  const rewardRouteAllowed = useRef(false)
  const rewardReturnView = useRef('home')
  const [authOpen, setAuthOpen] = useState(false)
  const [logoutConfirm, setLogoutConfirm] = useState(false)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [logoutNotice, setLogoutNotice] = useState(false)
  const [authError, setAuthError] = useState('')
  const [appError, setAppError] = useState('')
  const [dataLoading, setDataLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [selectedDate, setSelectedDate] = useState(() => localDateKey())
  const [visibleMonth, setVisibleMonth] = useState(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() }
  })
  const [celebration, setCelebration] = useState(0)
  const [queuedCelebration, setQueuedCelebration] = useState(0)
  const [checkinConfirmation, setCheckinConfirmation] = useState(null)
  const [dateNotice, setDateNotice] = useState('')
  const [darkMode, setDarkMode] = useState(
    () => window.localStorage.getItem('manofwords-theme') === 'dark',
  )

  useEffect(() => onAuthStateChanged(auth, (nextUser) => {
    setUser(nextUser)
    setAuthReady(true)
    setAuthError('')
    setAppError('')
    setProfilePhotoReview(null)
    setPendingImageReviews([])
    setProfileMenuOpen(false)
    setIsAdmin(false)
    if (nextUser) setLogoutNotice(false)
    setProfile({})
    setProfileLoaded(false)
    if (!nextUser) {
      setLogs([])
      setPromiseAccepted(false)
      setDataLoading(false)
    } else {
      setDataLoading(true)
    }
  }), [])

  useEffect(() => {
    let active = true
    if (!user) return undefined
    getIdTokenResult(user)
      .then((token) => {
        if (active) setIsAdmin(token.claims.admin === true)
      })
      .catch((error) => {
        if (active) {
          setIsAdmin(false)
          setAppError(friendlyError(error))
        }
      })
    return () => { active = false }
  }, [user])

  useEffect(() => {
    const timer = window.setInterval(() => {
      const nextDate = localDateKey()
      if (todayRef.current !== nextDate) {
        todayRef.current = nextDate
        const date = dateFromKey(nextDate)
        setToday(nextDate)
        setSelectedDate(nextDate)
        setVisibleMonth({ year: date.getFullYear(), month: date.getMonth() })
      }
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    function handlePopState() {
      const path = window.location.pathname.replace(/\/+$/, '') || '/'
      if (path === '/reward') {
        rewardRouteAllowed.current = false
      } else if (rewardRouteAllowed.current) {
        rewardRouteAllowed.current = false
        setView(rewardReturnView.current)
      }
    }

    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => {
    const path = window.location.pathname.replace(/\/+$/, '') || '/'
    if (view !== 'rewards' && path === '/reward') {
      rewardRouteAllowed.current = false
      window.history.replaceState(null, '', '/')
    }
  }, [view])

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light'
    window.localStorage.setItem('manofwords-theme', darkMode ? 'dark' : 'light')
  }, [darkMode])

  useEffect(() => {
    if (!user) return undefined

    let active = true
    async function loadUserData() {
      setDataLoading(true)
      setAppError('')
      try {
        const profileRef = doc(db, 'users', user.uid)
        const logsRef = collection(db, 'users', user.uid, 'dailyLogs')
        const reviewRef = doc(db, 'profileImageReviews', user.uid)
        const [profileSnapshot, logSnapshot, reviewSnapshot] = await Promise.all([
          getDoc(profileRef),
          getDocs(logsRef),
          getDoc(reviewRef),
        ])
        let profile = profileSnapshot.exists() ? profileSnapshot.data() : {}
        if (!profile.permanentId) {
          profile = { ...profile, permanentId: await ensurePermanentId(user.uid) }
        }
        let nextLogs = logSnapshot.docs
          .map((log) => ({
            date: log.id,
            status: log.data().status,
            recordedAt: log.data().recordedAt,
            automatic: log.data().automatic === true,
            rewardAmount: log.data().rewardAmount,
          }))
          .filter((entry) => entry.status === 'controlled' || entry.status === 'relapse')

        const lastRecordedDay = nextLogs.reduce((latest, entry) => (
          entry.date > latest ? entry.date : latest
        ), '')
        const trackingStart = profile.promiseStartedAt
          || (lastRecordedDay ? shiftDateKey(lastRecordedDay, 1) : '')
        let recoveredAutomaticDays = []
        if (trackingStart && trackingStart < today) {
          const missedDays = []
          for (let date = trackingStart; date < today; date = shiftDateKey(date, 1)) {
            if (!nextLogs.some((entry) => entry.date === date)) {
              missedDays.push(date)
            }
          }
          const recoveredDays = await Promise.all(missedDays.map((date) => runTransaction(
            db,
            async (transaction) => {
              const missedRef = doc(db, 'users', user.uid, 'dailyLogs', date)
              const existing = await transaction.get(missedRef)
              if (existing.exists()) {
                return {
                  date,
                  status: existing.data().status,
                  recordedAt: existing.data().recordedAt,
                  automatic: existing.data().automatic === true,
                }
              }
              const recordedAt = new Date().toISOString()
              transaction.set(missedRef, {
                date,
                status: 'relapse',
                recordedAt,
                automatic: true,
              })
              return { date, status: 'relapse', recordedAt, automatic: true }
            },
          )))
          recoveredAutomaticDays = recoveredDays.filter(
            (entry) => entry.status === 'relapse' && entry.automatic,
          )
          nextLogs = [
            ...nextLogs.filter((entry) => !recoveredDays.some((recovered) => recovered.date === entry.date)),
            ...recoveredDays,
          ]
        }

        if (active) {
          setLogs(nextLogs)
          if (recoveredAutomaticDays.length) {
            const recoveredDates = new Set(recoveredAutomaticDays.map((entry) => entry.date))
            const autoDeductions = summarizeCoins(nextLogs).ledger.filter(
              (entry) => recoveredDates.has(entry.date) && entry.type === 'deducted',
            )
            const coinDelta = autoDeductions.reduce((total, entry) => total + entry.amount, 0)
            setCheckinConfirmation({
              status: 'relapse',
              automatic: true,
              automaticCount: recoveredAutomaticDays.length,
              coinDelta,
            })
          }
          setProfile(profile)
          setProfilePhotoReview(reviewSnapshot.exists() ? reviewSnapshot.data() : null)
          setProfileLoaded(true)
          setPromiseAccepted(profile.promiseAccepted === true)
        }
      } catch (error) {
        if (active) {
          setAppError(friendlyError(error))
          setProfileLoaded(true)
        }
      } finally {
        if (active) setDataLoading(false)
      }
    }
    loadUserData()
    return () => { active = false }
  }, [user, today])

  const selectedStatus = useMemo(
    () => logs.find((entry) => entry.date === selectedDate)?.status || '',
    [logs, selectedDate],
  )
  const summary = useMemo(() => summarizeLogs(logs), [logs])
  const coins = useMemo(() => summarizeCoins(logs), [logs])
  const displayName = profile.displayName?.trim()
    || user?.displayName?.trim()
    || user?.email?.split('@')[0]
    || 'there'
  const selectedLog = logs.find((entry) => entry.date === selectedDate)
  const selectedLogs = useMemo(
    () => logs.filter((entry) => entry.date <= selectedDate),
    [logs, selectedDate],
  )
  const selectedSummary = useMemo(() => summarizeLogs(selectedLogs), [selectedLogs])
  const selectedRun = controlledRun(selectedLogs, selectedDate)

  function openRewards() {
    if (view === 'rewards') return
    rewardReturnView.current = view
    rewardRouteAllowed.current = true
    window.history.pushState(null, '', '/reward')
    setView('rewards')
  }

  function closeRewards() {
    rewardRouteAllowed.current = false
    window.history.replaceState(null, '', '/')
    setView(rewardReturnView.current)
  }

  function openImageReviews() {
    setPendingImageReviews([])
    setReviewsLoading(true)
    setView('image-reviews')
    setProfileMenuOpen(false)
  }
  const checkinCoinDelta = checkinConfirmation?.coinDelta || 0
  const checkinCoinAmount = Math.abs(checkinCoinDelta)
  const checkinCoinPenaltyLimit = checkinConfirmation?.automatic
    ? 10 * checkinConfirmation.automaticCount
    : 20


  async function acceptPromise() {
    if (!agreementChecked || !user) return
    setSaving(true)
    setAppError('')
    try {
      await setDoc(doc(db, 'users', user.uid), {
        promiseAccepted: true,
        promiseStartedAt: today,
      }, { merge: true })
      setPromiseAccepted(true)
    } catch (error) {
      setAppError(friendlyError(error))
    } finally {
      setSaving(false)
    }
  }

  async function chooseStatus(status) {
    if (!user || selectedDate !== today || selectedStatus || saving) return
    setSaving(true)
    setAppError('')
    const previousRun = controlledRun(logs, today)
    try {
      const logRef = doc(db, 'users', user.uid, 'dailyLogs', today)
      const recordedAt = new Date().toISOString()
      const rewardAmount = status === 'controlled'
        ? CONTROLLED_REWARD_AMOUNTS[Math.floor(Math.random() * CONTROLLED_REWARD_AMOUNTS.length)]
        : undefined
      const wasCreated = await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(logRef)
        if (existing.exists()) return false
        transaction.set(logRef, {
          date: today,
          status,
          recordedAt,
          automatic: false,
          ...(rewardAmount === undefined ? {} : { rewardAmount }),
        })
        return true
      })
      if (!wasCreated) {
        setAppError('A check-in for today already exists and cannot be changed.')
        const existing = await getDoc(logRef)
        if (existing.exists()) {
          setLogs((current) => [...current.filter((entry) => entry.date !== today), {
            date: today,
            status: existing.data().status,
            recordedAt: existing.data().recordedAt,
            automatic: existing.data().automatic === true,
            rewardAmount: existing.data().rewardAmount,
          }])
        }
        return
      }
      const updatedLogs = [...logs, {
        date: today,
        status,
        recordedAt,
        automatic: false,
        ...(rewardAmount === undefined ? {} : { rewardAmount }),
      }]
      setLogs(updatedLogs)
      setCheckinConfirmation({
        status,
        automatic: false,
        automaticCount: 0,
        coinDelta: status === 'controlled' ? rewardAmount : -Math.min(coins.balance, 20),
      })
      const nextRun = controlledRun(updatedLogs, today)
      if (status === 'controlled' && nextRun >= 7 && nextRun % 7 === 0 && nextRun > previousRun) {
        setQueuedCelebration(nextRun)
      }
    } catch (error) {
      setAppError(friendlyError(error))
    } finally {
      setSaving(false)
    }
  }

  async function logout() {
    try {
      await signOut(auth)
      setLogoutConfirm(false)
      setView('home')
      setLogoutNotice(true)
    } catch (error) {
      setAppError(friendlyError(error))
    }
  }

  async function saveProfile(values) {
    if (!user) return false
    try {
      await setDoc(doc(db, 'users', user.uid), {
        dateOfBirth: values.dateOfBirth || deleteField(),
        gender: values.gender || deleteField(),
      }, { merge: true })
      setProfile((current) => ({
        ...current,
        ...(values.dateOfBirth ? { dateOfBirth: values.dateOfBirth } : { dateOfBirth: undefined }),
        ...(values.gender ? { gender: values.gender } : { gender: undefined }),
      }))
      return true
    } catch (error) {
      setAppError(friendlyError(error))
      return false
    }
  }

  async function requestAccountDeletion() {
    const requestDeletion = httpsCallable(functions, 'requestAccountDeletion')
    const result = await requestDeletion()
    const scheduledAt = new Date(result.data.deletionScheduledAt)
    setProfile((current) => ({
      ...current,
      deletionRequestedAt: Date.now(),
      deletionScheduledAt: scheduledAt.getTime(),
    }))
    return scheduledAt
  }

  async function cancelAccountDeletion() {
    const cancelDeletion = httpsCallable(functions, 'cancelAccountDeletion')
    await cancelDeletion()
    setProfile((current) => {
      const next = { ...current }
      delete next.deletionRequestedAt
      delete next.deletionScheduledAt
      return next
    })
  }

  async function cancelPendingDeletion() {
    try {
      await cancelAccountDeletion()
      setAppError('')
      setView('home')
    } catch (error) {
      setAppError(friendlyError(error))
    }
  }

  function changeMonth(amount) {
    setVisibleMonth((current) => {
      const date = new Date(current.year, current.month + amount, 1)
      return { year: date.getFullYear(), month: date.getMonth() }
    })
    const date = new Date(visibleMonth.year, visibleMonth.month + amount, 1)
    const key = localDateKey(date)
    setSelectedDate(key <= today ? key : today)
  }

  function selectCalendarDate(date) {
    if (date < today) {
      setSelectedDate(date)
      return
    }
    if (date > today) {
      setDateNotice('future')
      return
    }
    setSelectedDate(date)
  }

  async function submitProfilePhoto(file) {
    if (!user) throw new Error('Sign in before updating your profile photo.')
    const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
    const imageRef = storageRef(storage, `profilePhotos/${user.uid}/${Date.now()}-${window.crypto.randomUUID()}.${extension}`)
    await uploadBytes(imageRef, file, { contentType: file.type })
    const photoURL = await getDownloadURL(imageRef)
    const review = {
      uid: user.uid,
      storagePath: imageRef.fullPath,
      photoURL,
      status: 'pending',
      submittedAt: serverTimestamp(),
    }
    await setDoc(doc(db, 'profileImageReviews', user.uid), review)
    setProfilePhotoReview({ ...review, submittedAt: new Date() })
  }

  useEffect(() => {
    if (view !== 'image-reviews' || !isAdmin) return undefined
    let active = true
    getDocs(query(collection(db, 'profileImageReviews'), where('status', '==', 'pending')))
      .then((snapshot) => {
        if (active) setPendingImageReviews(snapshot.docs.map((entry) => entry.data()))
      })
      .catch((error) => {
        if (active) setAppError(friendlyError(error))
      })
      .finally(() => {
        if (active) setReviewsLoading(false)
      })
    return () => { active = false }
  }, [view, isAdmin])

  async function reviewProfilePhoto(review, status) {
    try {
      const batch = writeBatch(db)
      batch.update(doc(db, 'profileImageReviews', review.uid), {
        status,
        reviewedAt: serverTimestamp(),
      })
      if (status === 'approved') {
        batch.set(doc(db, 'users', review.uid), { profilePhotoURL: review.photoURL }, { merge: true })
      }
      await batch.commit()
      setPendingImageReviews((current) => current.filter((entry) => entry.uid !== review.uid))
    } catch (error) {
      setAppError(friendlyError(error))
    }
  }

  function closeCheckinConfirmation() {
    setCheckinConfirmation(null)
    if (queuedCelebration > 0) {
      setCelebration(queuedCelebration)
      setQueuedCelebration(0)
    }
  }

  const currentPath = window.location.pathname.replace(/\/+$/, '') || '/'
  if (
    (currentPath === '/rewards' || currentPath === '/reward')
    && (currentPath !== '/reward' || !rewardRouteAllowed.current || view !== 'rewards')
  ) {
    return <NotFoundPage />
  }

  if (!authReady) {
    return <div className="loading-screen"><span className="brand-mark">M</span><span>Opening your space…</span></div>
  }

  return (
    <div className="app">
      <header className="site-header">
        <Brand />
        <nav className="main-nav" aria-label="Main navigation">
          <button aria-current={view === 'home' ? 'page' : undefined} aria-label="Home" className={view === 'home' ? 'nav-active' : ''} onClick={() => setView('home')} type="button"><Home className="nav-icon" size={16} /><span className="nav-label">Home</span></button>
          <button
            aria-current={view === 'calendar' ? 'page' : undefined}
            className={view === 'calendar' ? 'nav-active' : ''}
            onClick={() => {
              if (!user) setAuthOpen(true)
              else setView(promiseAccepted ? 'calendar' : 'home')
            }}
            type="button"
          ><CalendarDays className="nav-icon" size={16} /><span className="nav-label">Calendar</span></button>
          {user && (
            <>
              <button aria-current={view === 'streaks' ? 'page' : undefined} aria-label="Streak" className={view === 'streaks' ? 'nav-active' : ''} onClick={() => setView('streaks')} type="button"><Flame className="nav-icon" size={16} /><span className="nav-label">Streak</span></button>
              <button aria-current={view === 'coins' ? 'page' : undefined} aria-label="Super coins" className={view === 'coins' ? 'nav-active' : ''} onClick={() => setView('coins')} type="button"><Coins className="nav-icon" size={16} /><span className="nav-label">Super coins</span></button>
              <button aria-current={view === 'rewards' ? 'page' : undefined} aria-label="Rewards" className={view === 'rewards' ? 'nav-active' : ''} onClick={openRewards} type="button"><Gift className="nav-icon" size={16} /><span className="nav-label">Rewards</span></button>
            </>
          )}
        </nav>
        <div className="header-actions">
          {user ? (
            <>
              <button className="header-quick-link" onClick={() => setView('coins')} type="button" aria-label={`View Super Coins: ${formatCoins(coins.balance)}`}>
                <Coins size={16} /><span>{formatCoins(coins.balance)} Super Coins</span>
              </button>
              <button className="header-quick-link header-rewards-link" onClick={openRewards} type="button"><Gift size={16} /><span>Rewards</span></button>
              <div
                className="profile-menu-wrap"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) setProfileMenuOpen(false)
                }}
              >
                <button
                  aria-expanded={profileMenuOpen}
                  aria-haspopup="menu"
                  className="header-avatar profile-trigger"
                  onClick={() => setProfileMenuOpen((current) => !current)}
                  aria-label={`Open profile menu for ${displayName}`}
                  type="button"
                >
                  {(profile.profilePhotoURL || user.photoURL)
                    ? <img src={profile.profilePhotoURL || user.photoURL} alt="" referrerPolicy="no-referrer" />
                    : displayName.charAt(0).toUpperCase()}
                </button>
                {profileMenuOpen && (
                  <div className="profile-dropdown" role="menu">
                    <button onClick={() => { setView('profile'); setProfileMenuOpen(false) }} role="menuitem" type="button"><UserRound size={15} /> Profile</button>
                    <button onClick={() => { setView('settings'); setProfileMenuOpen(false) }} role="menuitem" type="button"><Settings size={15} /> Settings</button>
                    {isAdmin && <button onClick={openImageReviews} role="menuitem" type="button"><ClipboardCheck size={15} /> Image reviews</button>}
                    <button onClick={() => { setLogoutConfirm(true); setProfileMenuOpen(false) }} role="menuitem" type="button"><LogOut size={15} /> Log out</button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <button className="header-login" onClick={() => { setAuthOpen(true); setAuthError('') }} type="button">Log in</button>
              <button className="button button-small" onClick={() => { setAuthOpen(true); setAuthError('') }} type="button">Sign up <ArrowRight size={15} /></button>
            </>
          )}
        </div>
      </header>

      {appError && (
        <div className="error-banner" role="alert">
          <span>{appError}</span>
          <button onClick={() => setAppError('')} aria-label="Dismiss error" type="button"><X size={16} /></button>
        </div>
      )}

      {!user ? (
        <main className="landing" id="home">
          <section className="landing-copy">
            <span className="eyebrow"><span className="eyebrow-line" /> A COMMITMENT TO YOURSELF</span>
            <h1>Your word.<br /><em>Your way forward.</em></h1>
            <p className="landing-description">
              A quiet space to make a promise, keep it one day at a time, and find your footing again whenever you need to.
            </p>
            <div className="landing-actions">
              <button className="button button-primary" onClick={() => { setAuthOpen(true); setAuthError('') }} type="button">
                Make your promise <ArrowRight size={17} />
              </button>
              <span className="landing-note"><LockKeyhole size={14} /> Private. Personal. Yours.</span>
            </div>
            <div className="landing-proof">
              <span className="proof-icon"><ShieldCheck size={18} /></span>
              <span><strong>One honest check-in each day.</strong><small>No judgment. Just a record you can trust.</small></span>
            </div>
          </section>
          <aside className="landing-art" aria-label="Daily commitment illustration">
            <div className="art-glow" />
            <div className="art-card art-card-back">
              <span className="art-mark">M</span>
              <span className="art-small">YOUR WORD, YOURS TO KEEP</span>
            </div>
            <div className="art-card art-card-front">
              <div className="art-top"><span>MAN OF WORDS</span><span className="art-dot" /></div>
              <span className="art-date">A NEW DAY</span>
              <p>“I will show up<br />for myself.”</p>
              <span className="art-signature">One day at a time.</span>
              <div className="art-check"><Check size={17} /> TODAY, I KEPT MY WORD</div>
            </div>
            <div className="floating-seal"><Sparkles size={18} /><span>Begin<br />again.</span></div>
          </aside>
          <section className="landing-foot">
            <span>SMALL CHOICES. A STRONGER YOU.</span>
            <span>YOUR JOURNEY STARTS WITH TODAY.</span>
          </section>
        </main>
      ) : !profileLoaded ? (
        <main className="page-shell account-loading">
          <div className="data-loading"><span className="loading-dot" /> Loading your account…</div>
        </main>
      ) : profile.deletionScheduledAt && view !== 'settings' ? (
        <PendingDeletionPage
          onCancel={cancelPendingDeletion}
          onSettings={() => setView('settings')}
          scheduledAt={profile.deletionScheduledAt}
        />
      ) : view === 'rewards' ? (
        <RewardsPage
          coins={coins}
          displayName={displayName}
          now={clock.getTime()}
          onBack={closeRewards}
        />
      ) : view === 'streaks' ? (
        <StreakPage coins={coins} displayName={displayName} logs={logs} today={today} onBack={() => setView('home')} onCoinsClick={() => setView('coins')} />
      ) : view === 'coins' ? (
        <CoinsPage coins={coins} onBack={() => setView('streaks')} />
      ) : view === 'profile' ? (
        <ProfilePage
          onBack={() => setView('home')}
          onSave={saveProfile}
          onSubmitPhoto={submitProfilePhoto}
          onSettings={() => setView('settings')}
          permanentId={profile.permanentId}
          photoReview={profilePhotoReview}
          approvedPhotoUrl={profile.profilePhotoURL || user.photoURL}
          profile={profile}
          user={user}
        />
      ) : view === 'image-reviews' && isAdmin ? (
        <ProfileImageReviewPage
          loading={reviewsLoading}
          onApprove={(review) => reviewProfilePhoto(review, 'approved')}
          onBack={() => setView('home')}
          onReject={(review) => reviewProfilePhoto(review, 'rejected')}
          reviews={pendingImageReviews}
        />
      ) : view === 'settings' ? (
        <SettingsPage
          accountDeletionBackendReady={accountDeletionBackendReady}
          darkMode={darkMode}
          onBack={() => setView('profile')}
          onCancelDeletion={cancelAccountDeletion}
          onRequestDeletion={requestAccountDeletion}
          onToggleDarkMode={() => setDarkMode((current) => !current)}
          permanentId={profile.permanentId}
          profile={profile}
          user={user}
        />
      ) : view === 'calendar' ? (
        <main className="page-shell calendar-page">
          <div className="account-page-heading">
            <span className="eyebrow">ONE DAY AT A TIME</span>
            <h1>Your calendar.</h1>
            <p>Each selected day is saved and locked. Your next day opens when it arrives.</p>
          </div>
          {!promiseAccepted ? (
            <section className="promise-gate">
              <div className="gate-lock"><LockKeyhole size={21} /></div>
              <div><h2>Your daily space is waiting.</h2><p>Confirm your promise on Home to unlock your calendar.</p></div>
            </section>
          ) : dataLoading ? (
            <div className="data-loading"><span className="loading-dot" /> Loading your private calendar…</div>
          ) : (
            <div className="daily-layout calendar-page-layout">
              <Calendar
                logs={logs}
                onMonthChange={changeMonth}
                onSelectDate={selectCalendarDate}
                selectedDate={selectedDate}
                today={today}
                visibleMonth={visibleMonth}
              />
              <CalendarDetails
                date={selectedDate}
                entry={selectedLog}
                now={clock}
                run={selectedRun}
                score={selectedSummary.score}
                status={selectedLog?.status || ''}
              />
            </div>
          )}
        </main>
      ) : (
        <main className="dashboard page-shell" id="home">
          <section className="welcome-row">
            <div>
              <span className="eyebrow">A NEW DAY TO SHOW UP</span>
              <h1>Welcome back, {displayName}.</h1>
              <p>Your promise is built in the choices you make today.</p>
            </div>
            <div className="welcome-shortcuts">
              <button className="welcome-streak" onClick={() => setView('streaks')} type="button">
                <span className="welcome-flame"><Flame size={22} fill="currentColor" /></span>
                <span><strong>{summary.score} day{summary.score === 1 ? '' : 's'}</strong><small>on your word streak</small></span>
                <ArrowRight size={16} />
              </button>
              <button className="welcome-coins" onClick={() => setView('coins')} type="button">
                <span className="welcome-coins-icon"><Coins size={21} /></span>
                <span><strong>{formatCoins(coins.balance)} coins</strong><small>your Super Coins</small></span>
                <ArrowRight size={16} />
              </button>
            </div>
          </section>

          <section className={`promise-card ${promiseAccepted ? 'promise-complete' : ''}`}>
            <div className="promise-icon">{promiseAccepted ? <CheckCircle2 size={25} /> : <ShieldCheck size={25} />}</div>
            <div className="promise-content">
              <span className="eyebrow">{promiseAccepted ? 'PROMISE ACKNOWLEDGED' : 'A PROMISE TO YOURSELF'}</span>
              <h2>My word means something.</h2>
              <p>
                I will be honest with myself, take responsibility for my choices, and keep showing up. This space is for people ready to make that commitment.
              </p>
              {!promiseAccepted && (
                <div className="promise-confirm">
                  <label className="promise-checkbox">
                    <input checked={agreementChecked} onChange={(event) => setAgreementChecked(event.target.checked)} type="checkbox" />
                    <span className="custom-checkbox"><Check size={13} /></span>
                    <span>I understand and choose to make this promise to myself.</span>
                  </label>
                  <button className="button button-dark" disabled={!agreementChecked || saving} onClick={acceptPromise} type="button">
                    {saving ? 'Saving…' : 'I give my word'} <ArrowRight size={16} />
                  </button>
                </div>
              )}
            </div>
            <span className="promise-watermark">M</span>
          </section>

          {promiseAccepted ? (
            <>
              <div className="section-heading" id="check-in">
                <div><span className="eyebrow">KEEP IT HONEST</span><h2>Your daily check-in</h2></div>
                <span className="once-note"><LockKeyhole size={13} /> One choice. No edits.</span>
              </div>
              {dataLoading ? (
                <div className="data-loading"><span className="loading-dot" /> Loading your private check-ins…</div>
              ) : (
                <div className="daily-layout">
                  <Calendar
                    logs={logs}
                    onMonthChange={changeMonth}
                    onSelectDate={selectCalendarDate}
                    selectedDate={selectedDate}
                    today={today}
                    visibleMonth={visibleMonth}
                  />
                  <CheckInPanel
                    coinEntry={coins.ledger.find((entry) => entry.date === selectedDate && entry.type !== 'bonus')}
                    date={selectedDate}
                    entry={selectedLog}
                    logs={logs}
                    onChoose={chooseStatus}
                    saving={saving}
                    status={selectedStatus}
                    today={today}
                    now={clock}
                  />
                </div>
              )}
              <section className="gentle-reminder">
                <span className="reminder-icon"><Sparkles size={18} /></span>
                <p><strong>Progress isn’t perfection.</strong> If today is hard, come back tomorrow. Your next choice still matters.</p>
                <span className="reminder-mark">M.</span>
              </section>
            </>
          ) : (
            <section className="promise-gate">
              <div className="gate-lock"><LockKeyhole size={21} /></div>
              <div><h2>Your daily space is waiting.</h2><p>Confirm your promise above to unlock the calendar and check-ins.</p></div>
            </section>
          )}
        </main>
      )}

      <footer className="site-footer">
        <span>MAN OF WORDS <i>·</i> BUILT ON HONESTY</span>
        <span>Your journey stays yours.</span>
      </footer>

      {authOpen && !user && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthOpen(false) }}>
          <div className="auth-modal">
            <AuthPanel authError={authError} onClose={() => setAuthOpen(false)} onError={setAuthError} onSuccess={() => setAuthOpen(false)} />
            {authError && <p className="auth-error" role="alert">{authError}</p>}
          </div>
        </div>
      )}

      {logoutConfirm && user && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setLogoutConfirm(false) }}>
          <section className="celebration-card" role="dialog" aria-modal="true" aria-labelledby="logout-confirm-title">
            <button className="celebration-close" onClick={() => setLogoutConfirm(false)} aria-label="Close logout confirmation" type="button"><X size={18} /></button>
            <div className="celebration-spark"><LogOut size={23} /></div>
            <span className="eyebrow">YOUR PROGRESS IS SAVED</span>
            <h2 id="logout-confirm-title">Log out of Man of Words?</h2>
            <p>Your private check-ins will stay saved. You can sign back in any time.</p>
            <div className="logout-confirm-actions">
              <button className="button button-outline" onClick={() => setLogoutConfirm(false)} type="button">Stay signed in</button>
              <button className="button button-danger" onClick={logout} type="button">Log out</button>
            </div>
          </section>
        </div>
      )}

      {logoutNotice && !user && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setLogoutNotice(false) }}>
          <section className="celebration-card" role="dialog" aria-modal="true" aria-labelledby="logout-notice-title">
            <div className="celebration-spark"><ShieldCheck size={24} /></div>
            <span className="eyebrow">SIGNED OUT SECURELY</span>
            <h2 id="logout-notice-title">Anytime you want to come back.</h2>
            <p>Your data stays saved and protected. Sign in again whenever you’re ready.</p>
            <button className="button button-primary" onClick={() => setLogoutNotice(false)} type="button">Back to site</button>
          </section>
        </div>
      )}

      {checkinConfirmation && (
        <div
          className="modal-backdrop checkin-confirmation-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeCheckinConfirmation()
          }}
        >
          <section className="checkin-confirmation-card" role="dialog" aria-modal="true" aria-labelledby="checkin-confirmation-title">
            <button className="celebration-close" onClick={closeCheckinConfirmation} aria-label="Close check-in confirmation" type="button"><X size={18} /></button>
            <div
              className={`coin-reward-animation ${checkinCoinDelta > 0 ? 'coin-reward-credit' : checkinCoinDelta < 0 ? 'coin-reward-deduction' : 'coin-reward-empty'}`}
              aria-hidden="true"
            >
              <span className="coin-drop coin-drop-one"><Coins size={19} /></span>
              <span className="coin-drop coin-drop-two"><Coins size={23} /></span>
              <span className="coin-drop coin-drop-three"><Coins size={16} /></span>
              <span className="coin-drop-target"><Coins size={34} /></span>
            </div>
            <span className="eyebrow">{checkinConfirmation.automatic ? 'MISSED DAY RECORDED' : 'TODAY’S CHOICE IS LOCKED'}</span>
            <h2 id="checkin-confirmation-title">
              {checkinConfirmation.automatic
                ? 'Automatic relapse recorded'
                : 'Check-in saved'}
            </h2>
            <div className={`checkin-coin-total ${checkinCoinDelta > 0 ? 'coin-total-credit' : checkinCoinDelta < 0 ? 'coin-total-deduction' : 'coin-total-empty'}`}>
              <strong>{checkinCoinDelta > 0 ? '+' : checkinCoinDelta < 0 ? '−' : ''}{formatCoins(checkinCoinAmount)}</strong>
              <span>Super Coins {checkinCoinDelta > 0 ? 'credited' : 'deducted'}</span>
            </div>
            <p>
              {checkinConfirmation.automatic
                ? `${checkinConfirmation.automaticCount} missed ${checkinConfirmation.automaticCount === 1 ? 'day was' : 'days were'} automatically recorded as relapse.`
                : <>Your <strong>{checkinConfirmation.status === 'controlled' ? 'Controlled' : 'Relapse'}</strong> choice has been recorded. You can make your next check-in when a new day begins.</>}
            </p>
            <p className="checkin-coin-explanation">
              {checkinCoinDelta > 0
                ? `${formatCoins(checkinCoinAmount)} coins have been added to your balance.`
                : checkinCoinDelta < 0
                  ? `${formatCoins(checkinCoinAmount)} coins deducted from your available balance${checkinCoinAmount < checkinCoinPenaltyLimit ? '; the balance cannot go below zero' : ''}.`
                  : 'There were no coins available to deduct from your balance.'}
            </p>
            <strong className="checkin-balance-now">Balance now: {formatCoins(coins.balance)} Super Coins</strong>
            <button className="button button-primary" onClick={closeCheckinConfirmation} type="button">Done</button>
          </section>
        </div>
      )}

      {celebration > 0 && (
        <div className="modal-backdrop celebration-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCelebration(0) }}>
          <section className="celebration-card" role="dialog" aria-modal="true" aria-labelledby="celebration-title">
            <button className="celebration-close" onClick={() => setCelebration(0)} aria-label="Close celebration" type="button"><X size={18} /></button>
            <div className="celebration-spark"><Sparkles size={26} /></div>
            <span className="eyebrow">A MOMENT WORTH NOTICING</span>
            <h2 id="celebration-title">Happy {celebration}-day streak!</h2>
            <p>Seven days at a time, you’ve kept showing up for yourself. Be proud of this moment.</p>
            <button className="button button-primary" onClick={() => setCelebration(0)} type="button">Keep going <ArrowRight size={16} /></button>
          </section>
        </div>
      )}

      {dateNotice && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDateNotice('') }}>
          <section className="celebration-card" role="dialog" aria-modal="true" aria-labelledby="date-notice-title">
            <button className="celebration-close" onClick={() => setDateNotice('')} aria-label="Close notice" type="button"><X size={18} /></button>
            <div className="celebration-spark"><CalendarDays size={24} /></div>
            <span className="eyebrow">DATE UNAVAILABLE</span>
            <h2 id="date-notice-title">That day hasn’t arrived yet.</h2>
            <p>Future check-ins become available when the day arrives.</p>
            <button className="button button-primary" onClick={() => setDateNotice('')} type="button">Got it</button>
          </section>
        </div>
      )}
    </div>
  )
}

export default App
