export const firebaseConfig = {
  apiKey:
    import.meta.env.VITE_FIREBASE_API_KEY ||
    "AIzaSyDApPTLKej5IJEPtJ_WhnXFlXlug-mAytQ",
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ||
    "otayori-creator-app.firebaseapp.com",
  projectId:
    import.meta.env.VITE_FIREBASE_PROJECT_ID || "otayori-creator-app",
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ||
    "otayori-creator-app.firebasestorage.app",
  messagingSenderId:
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "114340853639",
  appId:
    import.meta.env.VITE_FIREBASE_APP_ID ||
    "1:114340853639:web:d6b034776996c456448522",
};
