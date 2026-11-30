export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAV9iAHGcISrYF0PR3wVZekkyKONlO26_A",
  authDomain: "nysc-cds-checkin.firebaseapp.com",
  projectId: "nysc-cds-checkin",
  storageBucket: "nysc-cds-checkin.firebasestorage.app",
  messagingSenderId: "429002366026",
  appId: "1:429002366026:web:9ab29432d9468ec2181ab3",
};

export const VENUE = {
  lat: 6.5132891,
  lng: 3.3559699,
  name: "NYSC Surulere CDS Venue",
};

export const RADIUS_M = 100;
export const MAX_ACCURACY_M = 150;
export const ADMIN_EMAIL = "kingsleyalozor@gmail.com";
export const DEFAULT_LATE_AFTER = "08:30";

// TEST_MODE: true skips Firestore writes so you can test the UI without saving.
export const TEST_MODE = false;

// BLOCK_PRIVATE: blocks sessions where localStorage is genuinely unavailable.
export const BLOCK_PRIVATE = true;
