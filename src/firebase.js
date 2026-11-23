import { getApp, getApps, initializeApp } from 'firebase/app'
import { getAuth } from 'firebase/auth'
import { getFirestore } from 'firebase/firestore'
import { getFunctions } from 'firebase/functions'

const firebaseConfig = {
  apiKey: 'AIzaSyB6ifhufOMhDMlVhF_6L2Ge_1bAiaAvBIw',
  authDomain: 'manofwords-52e87.firebaseapp.com',
  projectId: 'manofwords-52e87',
  storageBucket: 'manofwords-52e87.firebasestorage.app',
  messagingSenderId: '996014757746',
  appId: '1:996014757746:web:bea2cbfd07e61508c22feb',
  measurementId: 'G-2NNZP805WB',
}

const app = getApps().length ? getApp() : initializeApp(firebaseConfig)

export const auth = getAuth(app)
export const db = getFirestore(app)
export const functions = getFunctions(app)
export const accountDeletionBackendReady = import.meta.env.VITE_ACCOUNT_DELETION_ENABLED === 'true'
