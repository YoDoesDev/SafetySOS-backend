import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";

const firebaseApp =
  getApps()[0] ??
  initializeApp({
    credential: cert(JSON.parse(process.env.FIREBASE_ADMIN_KEY)),
  });

const messaging = getMessaging(firebaseApp);

export async function sendPush(token, { type, title, body }) {
  return messaging.send({
    token,
    notification: { title, body },
    data: { type }, // e.g. "message", "chat_request", "emergency"
  });
}